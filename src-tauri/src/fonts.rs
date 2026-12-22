//! Terminal font discovery.
//!
//! WKWebView hides fonts the user installed (`~/Library/Fonts`,
//! `/Library/Fonts`) from CSS, so naming such a family silently renders a
//! fallback. Rust finds the family and hands the font bytes to the web view.
//! Callers pass a family name only, never a path.

use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use std::sync::Arc;

use fontdb::{Database, FaceInfo, Source, Style, Weight};
use parking_lot::Mutex;
use serde::Serialize;

use crate::AppError;

const MAX_FAMILY_CHARS: usize = 128;
const MAX_FACE_BYTES: usize = 32 * 1024 * 1024;
const COLLECTION_MAGIC: &[u8] = b"ttcf";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FontSource {
    /// The web view resolves the family by name.
    WebView,
    /// The web view cannot see the family; read each face and register it.
    Data,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontFaceDescriptor {
    pub weight: u16,
    pub italic: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedFont {
    pub family: String,
    pub source: FontSource,
    pub faces: Vec<FontFaceDescriptor>,
}

#[derive(Default)]
pub struct FontCatalog {
    database: Mutex<Option<Arc<Database>>>,
}

impl FontCatalog {
    /// Monospaced families usable in the terminal, rescanned on every call so
    /// newly installed fonts appear without a restart.
    pub fn list(&self) -> Vec<String> {
        let database = Arc::new(load_all_fonts());
        let families = terminal_families(&database);
        *self.database.lock() = Some(database);
        families
    }

    /// `None` when the family is not installed.
    pub fn resolve(&self, family: &str) -> Result<Option<ResolvedFont>, AppError> {
        validate_family(family)?;
        let mut database = Arc::new(load_user_fonts());
        if faces_of(&database, family).is_empty() {
            database = Arc::new(load_all_fonts());
        }
        let resolved = resolve_in(&database, family);
        *self.database.lock() = Some(database);
        Ok(resolved)
    }

    pub fn read_face(&self, family: &str, weight: u16, italic: bool) -> Result<Vec<u8>, AppError> {
        validate_family(family)?;
        let cached = self.database.lock().clone();
        let database = cached.unwrap_or_else(|| Arc::new(load_all_fonts()));
        read_face_in(&database, family, weight, italic)
    }
}

fn validate_family(family: &str) -> Result<(), AppError> {
    let invalid = family.trim().is_empty()
        || family.chars().count() > MAX_FAMILY_CHARS
        || family.chars().any(char::is_control);
    if invalid {
        return Err(AppError::Message("font family name is invalid".into()));
    }
    Ok(())
}

fn load_all_fonts() -> Database {
    let mut database = Database::new();
    database.load_system_fonts();
    database
}

/// Only the folders the web view cannot see, which keeps startup fast.
fn load_user_fonts() -> Database {
    let mut database = Database::new();
    if cfg!(target_os = "macos") {
        database.load_fonts_dir("/Library/Fonts");
        if let Some(home) = std::env::var_os("HOME") {
            database.load_fonts_dir(Path::new(&home).join("Library/Fonts"));
        }
    }
    database
}

fn family_name(face: &FaceInfo) -> Option<&str> {
    face.families.first().map(|(name, _)| name.as_str())
}

fn faces_of<'a>(database: &'a Database, family: &str) -> Vec<&'a FaceInfo> {
    database
        .faces()
        .filter(|face| face.families.iter().any(|(name, _)| name == family))
        .collect()
}

fn terminal_families(database: &Database) -> Vec<String> {
    let mut regular_faces: BTreeMap<&str, &FaceInfo> = BTreeMap::new();
    for face in database.faces() {
        let Some(name) = family_name(face) else {
            continue;
        };
        // Dot-prefixed families are private to macOS. "Propo" Nerd Fonts have
        // proportional icons by design.
        if name.starts_with('.') || name.ends_with(" Propo") || face.style != Style::Normal {
            continue;
        }
        let distance = |candidate: &FaceInfo| candidate.weight.0.abs_diff(Weight::NORMAL.0);
        regular_faces
            .entry(name)
            .and_modify(|best| {
                if distance(face) < distance(best) {
                    *best = face;
                }
            })
            .or_insert(face);
    }
    regular_faces
        .into_iter()
        .filter(|(_, face)| is_terminal_face(database, face))
        .map(|(name, _)| name.to_string())
        .collect()
}

/// Checks real glyph widths: many Nerd Fonts are not flagged as monospaced
/// because of their double-width icons, although their text is.
fn is_terminal_face(database: &Database, face: &FaceInfo) -> bool {
    let needs_data = source_of(face) == FontSource::Data;
    database
        .with_face_data(face.id, |data, index| {
            if needs_data && data.starts_with(COLLECTION_MAGIC) {
                return false;
            }
            let Ok(parsed) = ttf_parser::Face::parse(data, index) else {
                return false;
            };
            let mut widths = HashSet::new();
            for character in ['i', 'W', 'm', '0', '.'] {
                let Some(width) = parsed
                    .glyph_index(character)
                    .and_then(|glyph| parsed.glyph_hor_advance(glyph))
                else {
                    return false;
                };
                widths.insert(width);
            }
            widths.len() == 1
        })
        .unwrap_or(false)
}

fn source_of(face: &FaceInfo) -> FontSource {
    let path = match &face.source {
        Source::File(path) | Source::SharedFile(path, _) => path.as_path(),
        Source::Binary(_) => return FontSource::Data,
    };
    if cfg!(target_os = "macos") && !path.starts_with("/System") {
        FontSource::Data
    } else {
        FontSource::WebView
    }
}

fn resolve_in(database: &Database, family: &str) -> Option<ResolvedFont> {
    let faces = faces_of(database, family);
    let source = source_of(faces.first()?);
    let mut descriptors: Vec<FontFaceDescriptor> = Vec::new();
    for face in faces {
        let descriptor = FontFaceDescriptor {
            weight: face.weight.0,
            italic: face.style != Style::Normal,
        };
        // The terminal draws regular and bold text only.
        let used = matches!(descriptor.weight, 400 | 700);
        if used && !descriptors.contains(&descriptor) {
            descriptors.push(descriptor);
        }
    }
    descriptors.sort_by_key(|face| (face.italic, face.weight));
    Some(ResolvedFont {
        family: family.to_string(),
        source,
        faces: descriptors,
    })
}

fn read_face_in(
    database: &Database,
    family: &str,
    weight: u16,
    italic: bool,
) -> Result<Vec<u8>, AppError> {
    let face = faces_of(database, family)
        .into_iter()
        .find(|face| face.weight.0 == weight && (face.style != Style::Normal) == italic)
        .ok_or_else(|| AppError::Message(format!("font is not installed: {family}")))?;
    database
        .with_face_data(face.id, |data, _| {
            if data.starts_with(COLLECTION_MAGIC) {
                return Err(AppError::Message(format!(
                    "font collections are not supported: {family}"
                )));
            }
            if data.len() > MAX_FACE_BYTES {
                return Err(AppError::Message(format!(
                    "font file is too large: {family}"
                )));
            }
            Ok(data.to_vec())
        })
        .ok_or_else(|| AppError::Message(format!("font could not be read: {family}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unusable_family_names() {
        let catalog = FontCatalog::default();
        for family in ["", "   ", "Bad\nName", &"x".repeat(129)] {
            assert!(catalog.resolve(family).is_err(), "{family:?}");
            assert!(catalog.read_face(family, 400, false).is_err(), "{family:?}");
        }
    }

    #[test]
    fn a_path_is_never_treated_as_a_font() {
        let catalog = FontCatalog::default();
        let resolved = catalog.resolve("/etc/passwd").expect("valid name");
        assert!(resolved.is_none());
        assert!(catalog.read_face("/etc/passwd", 400, false).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn lists_monospaced_families_and_leaves_system_fonts_to_the_web_view() {
        let catalog = FontCatalog::default();
        let families = catalog.list();
        assert!(families.iter().any(|name| name == "Menlo"));
        assert!(!families.iter().any(|name| name == "Helvetica"));
        assert!(!families.iter().any(|name| name.starts_with('.')));

        let menlo = catalog.resolve("Menlo").expect("resolve").expect("found");
        assert_eq!(menlo.source, FontSource::WebView);
    }
}
