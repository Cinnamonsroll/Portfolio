import { toDateString, type RawProject } from "@/lib/types";

const project: RawProject = {
  title: "Trigr",
  description: "A native Windows text expander. Type a trigger and it expands into text, captured arguments, or Trill scripted output, anywhere you type.",
  synopsis: "Native Windows text expander written in Rust with GPUI and the Trill scripting language",
  tags: ["gpui", "desktop", "rust", "nextjs"],
  hero: { src: "/projects/trigr/hero.svg", alt: "Trigr" },
  images: [
    { src: "/projects/trigr/website.png", alt: "Trigr website" },
    { src: "/projects/trigr/app.png", alt: "Trigr app interface" },
  ],
  date: { start: toDateString("2026-05-06"), end: toDateString("2026-12-15") },
  links: [
    { name: "Website", url: "https://trigr.pancake.wtf" },
    { name: "GitHub", url: "https://github.com/TrigrApp" },
  ],
  collaborators: [
    { name: "null8626", github: "https://github.com/null8626", role: "Github contributor" },
  ],
  status: "active",
};

export default project;
