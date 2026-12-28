//! The few times of Jira that have to be understood here.

/// Milliseconds since 1970 of what Jira writes, such as
/// `2026-12-28T10:00:00.000+0300`.
pub(super) fn instant(written: &str) -> Option<i64> {
    let (time, rest) = (written.get(..19)?, written.get(19..)?);
    let signs = [4, 7, 10, 13, 16].map(|at| time.as_bytes()[at]);
    let part = |from: usize| number(time.get(from..from + 2)?);
    let year = number(time.get(..4)?)?;
    let [month, day, hours, minutes, seconds] =
        [part(5)?, part(8)?, part(11)?, part(14)?, part(17)?];
    let is_time = signs == *b"--T::"
        && (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && hours < 24
        && minutes < 60
        // One of them can be added at the end of a year.
        && seconds <= 60;

    let (fraction, zone) = match rest.strip_prefix('.') {
        Some(rest) => rest.split_at(rest.find(|char: char| !char.is_ascii_digit())?),
        None => ("", rest),
    };
    let millis = number(format!("{fraction:0<3}").get(..3)?)?;
    let ahead = match zone.strip_prefix(['+', '-']) {
        None => (zone == "Z").then_some(0)?,
        Some(digits) => {
            let hours = number(digits.get(..2)?)?;
            let minutes = digits.get(2..)?;
            let minutes = minutes.strip_prefix(':').unwrap_or(minutes);
            let ahead = hours * 60 + (minutes.len() == 2).then(|| number(minutes))??;
            if zone.starts_with('-') {
                -ahead
            } else {
                ahead
            }
        }
    };
    let minutes = (days_until(year, month, day) * 24 + hours) * 60 + minutes - ahead;
    is_time.then_some((minutes * 60 + seconds) * 1000 + millis)
}

/// Such as `2026-12-28`, of milliseconds since 1970 in Greenwich: Jira keeps a
/// date that somebody has chosen like that.
pub(super) fn date(millis: &str) -> Option<String> {
    let days = millis.parse::<i64>().ok()?.div_euclid(24 * 60 * 60 * 1000);
    // Nobody means one before 1 or after 9999.
    if !(days_until(1, 1, 1)..=days_until(9999, 12, 31)).contains(&days) {
        return None;
    }
    // Never later than it, and only a few years before it.
    let year = 1970 + days.div_euclid(if days < 0 { 365 } else { 366 });
    let year = (year..).find(|year| days < days_until(year + 1, 1, 1))?;
    let month = (1..=12).rfind(|month| days_until(year, *month, 1) <= days)?;
    let day = days - days_until(year, month, 1) + 1;
    Some(format!("{year:04}-{month:02}-{day:02}"))
}

/// From 1970 until this day.
fn days_until(year: i64, month: i64, day: i64) -> i64 {
    // Years that begin in March, so that a leap day is the last one.
    let (year, month) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let leaps = year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400);
    year * 365 + leaps + (month * 153 + 2) / 5 + day - 719_469
}

/// Of digits alone.
fn number(digits: &str) -> Option<i64> {
    let is_number = digits.bytes().all(|byte| byte.is_ascii_digit());
    is_number.then(|| digits.parse().ok())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_the_instants_of_jira() {
        let day = 24 * 60 * 60 * 1000;
        for (written, millis) in [
            ("1970-01-01T00:00:00.000+0000", 0),
            ("1970-01-02T00:00:00Z", day),
            ("1969-12-31T23:59:59.999Z", -1),
            ("2000-02-29T23:59:59.000+0000", 951_868_799_000),
            ("2026-12-28T10:00:00.000+0300", 1_798_441_200_000),
            ("2026-12-28T10:00:00.5+03:00", 1_798_441_200_500),
            ("2026-12-28T01:30:00.123456-0530", 1_798_441_200_123),
        ] {
            assert_eq!(instant(written), Some(millis), "{written}");
        }
        for written in [
            "",
            "yesterday",
            "2026-12-28",
            "2026-12-28T10:00:00",
            "2026-12-28T10:00:00.000",
            "2026-12-28T10:00:00.000+03",
            "2026-12-28T10:00:00.000+3:00",
            "2026-12-28T10:00:00.000+03000",
            "2026-12-28T10:00:00.000 UTC",
            "2026-13-28T10:00:00.000+0300",
            "2026-12-28T24:00:00.000+0300",
            "2026-12-28 10:00:00.000+0300",
            "2026-12-28T+1:00:00.000+0300",
            "2026-12-28T10:00:00.000+0ş0",
            "2026-12-28T10:00:0ş",
        ] {
            assert_eq!(instant(written), None, "{written}");
        }
    }

    #[test]
    fn writes_the_dates_of_jira() {
        for (millis, written) in [
            ("0", "1970-01-01"),
            ("-1", "1969-12-31"),
            ("951782400000", "2000-02-29"),
            ("1798416000000", "2026-12-28"),
            ("1798502399999", "2026-12-28"),
            ("1798675200000", "2026-12-31"),
            ("1798761600000", "2027-01-01"),
            ("-62135596800000", "0001-01-01"),
            ("253402300799999", "9999-12-31"),
        ] {
            assert_eq!(date(millis).as_deref(), Some(written), "{millis}");
        }
        for millis in ["", "soon", "1.5", "253402300800000", "-9223372036854775808"] {
            assert_eq!(date(millis), None, "{millis}");
        }
    }
}
