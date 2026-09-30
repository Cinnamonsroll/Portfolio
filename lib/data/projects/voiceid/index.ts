import { toDateString, type RawProject } from "@/lib/types";

const project: RawProject = {
  title: "VoiceID",
  description:
    "A passwordless voice login system. You register with a username and record five short sentences; from then on, signing in is as simple as reading one sentence into your microphone. Speaker recognition over a browser recording, with no password ever stored.",
  synopsis: "Sign in by just speaking",
  tags: ["voice", "python", "fastapi", "nextjs"],
  hero: { src: "/projects/voiceid/hero.svg", alt: "VoiceID" },
  images: [
    { src: "/projects/voiceid/login.png", alt: "VoiceID voice login page" },
    {
      src: "/projects/voiceid/register.mp4",
      alt: "Recording the five enrolment sentences, one prompt at a time",
    },
    { src: "/projects/voiceid/home.png", alt: "VoiceID home page after a successful login" },
    {
      src: "/projects/voiceid/video.mp4",
      alt: "The whole flow end to end: register, then sign in with your voice",
    },
  ],
  date: { start: toDateString("2026-09-29") },
  links: [
    { name: "GitHub", url: "https://github.com/Cinnamonsroll/voiceid" },
  ],
  status: "active",
};

export default project;