import { toDateString, type RawBlog } from "@/lib/types";

const blog: RawBlog = {
  title: "Making a Voice Login: The Idea",
  description:
    "Why I built VoiceID, a passwordless voice login, and how the frontend records your voice. MIME negotiation, the never-sent prompts, and staged registration.",
  hero: {
    src: "/words/making-a-voice-login-the-idea/hero.svg",
    alt: "A microphone with an audio waveform",
  },
  images: [
    { src: "/projects/voiceid/login.png", alt: "The voice login page: type a username, read the sentence" },
    {
      src: "/projects/voiceid/register.mp4",
      alt: "Enrolment, one prompt at a time until five samples are recorded",
    },
  ],
  tags: ["voice", "nextjs", "typescript"],
  date: { start: toDateString("2026-09-27") },
};

export default blog;