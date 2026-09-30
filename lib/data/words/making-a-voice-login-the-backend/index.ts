import { toDateString, type RawBlog } from "@/lib/types";

const blog: RawBlog = {
  title: "Making a Voice Login: The Backend",
  description:
    "Turning an untrusted browser blob into a clean 16 kHz mono speech sample: ffprobe, ffmpeg, Silero VAD, hull trimming, and the failure modes in between.",
  hero: {
    src: "/words/making-a-voice-login-the-backend/hero.svg",
    alt: "An audio signal flowing through the processing pipeline",
  },
  images: [
    {
      src: "/projects/voiceid/video.mp4",
      alt: "The finished flow, from registering a voice to signing in with it",
    },
  ],
  tags: ["voice", "python", "fastapi"],
  date: { start: toDateString("2026-09-28") },
};

export default blog;