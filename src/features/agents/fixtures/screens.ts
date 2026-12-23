import type { ScreenLine } from "@/features/terminal/screen";
import type { AgentQuestion } from "@/lib/tauri/claude";
import screens from "./screens.json";

type Recordings = typeof screens;

/** What Claude Code 2.1.357 had on the screen; two texts where some was dim. */
export function recorded<R extends keyof Recordings>(
  recording: R,
  step: keyof Recordings[R],
): ScreenLine[] {
  const lines = recordings[recording]![step as string]!;
  return lines.map((line) =>
    typeof line === "string"
      ? { text: line, plain: line }
      : { text: line[0]!, plain: line[1]! },
  );
}
const recordings: Record<
  string,
  Record<string, (string | string[])[]>
> = screens;

const option = (label: string, description: string) => ({ label, description });
const single = (header: string, question: string): AgentQuestion => ({
  question,
  header,
  multiSelect: false,
  options: [option("Kart", "kart ile"), option("Havale", "havale ile")],
  hasPreview: false,
});

export const FIRST = single("Bir", "Birinci soru?");
export const SECOND = single("İki", "İkinci soru?");
export const WAY = single("Bir", "Birinci soru: hangi yol?");
export const WHICH: AgentQuestion = {
  question: "İkinci soru: hangileri olsun?",
  header: "İki",
  multiSelect: true,
  options: [
    option("Kart", "kart"),
    option("Havale", "havale"),
    option("Nakit", "nakit"),
  ],
  hasPreview: false,
};
export const SEVERAL: AgentQuestion = {
  question: "Hangileri?",
  header: "Yollar",
  multiSelect: true,
  options: [
    option("Kart", "kart ile"),
    option("Havale", "havale ile"),
    option("Nakit", "nakit"),
  ],
  hasPreview: false,
};
export const PLACE: AgentQuestion = {
  question:
    "İade kayıtları **nerede** dursun? Sipariş tablosunda `refunded_at` ve `refund_amount` alanları açabilirim ya da `refunds` adında ayrı bir tablo kurabilirim. Ayrı tablo, bir siparişin birden çok kez iade edilmesine izin verir; örneğin kargo ücreti ayrı, ürün ayrı iade edilebilir.",
  header: "Kayıt yeri",
  multiSelect: false,
  options: [
    option(
      "Ayrı tablo (Recommended)",
      "Yeni bir `refunds` tablosu açılır, her iade ayrı satır olur ve geçmiş kaybolmaz; migration bir tablo daha ekler.",
    ),
    option(
      "Siparişin içinde",
      "Sipariş tablosuna iki alan eklenir. Daha az kod ister ama yalnız tek iade tutar.",
    ),
  ],
  hasPreview: false,
};
