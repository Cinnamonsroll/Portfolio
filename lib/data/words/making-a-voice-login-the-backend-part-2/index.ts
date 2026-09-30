import { toDateString, type RawBlog } from "@/lib/types";

const blog: RawBlog = {
  title: "Making a Voice Login: The Backend, Part 2",
  description:
    "ECAPA-TDNN embeddings, cosine similarity, the median aggregation, the hand-picked threshold, and how sessions and rate limits hold the door.",
  hero: {
    src: "/words/making-a-voice-login-the-backend-part-2/hero.svg",
    alt: "Two voice embeddings compared with a similarity score",
  },
  images: [
    { src: "/projects/voiceid/home.png", alt: "In, and onto the home page" },
  ],
  tags: ["voice", "python", "recognition"],
  date: { start: toDateString("2026-09-29") },
};

export default blog;