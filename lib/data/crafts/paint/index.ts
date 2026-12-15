import { toDateString, type RawCraft } from "@/lib/types";

const craft: RawCraft = {
  title: "Paint",
  description:
    "Pigments that mix like real paint: cadmium yellow and ultramarine make green, red and white make pink. Water thins strokes out and wet paint smudges.",
  icon: { src: "/crafts/paint/icon.svg", alt: "Paint" },
  date: { start: toDateString("2026-12-15") },
  tags: ["canvas", "html", "interactive"],
};

export default craft;
