import type { Blog } from "@/lib/types";
import { slugify } from "@/lib/utils";
import makeALanguage from "./making-a-programming-language/index";
import lexer from "./making-a-language-the-lexer/index";
import parser from "./making-a-language-the-parser/index";
import evaluator from "./making-a-language-the-evaluator/index";
import usingSpark from "./making-a-language-using-spark/index";
import voiceIdea from "./making-a-voice-login-the-idea/index";
import voiceBackend from "./making-a-voice-login-the-backend/index";
import voiceBackendTwo from "./making-a-voice-login-the-backend-part-2/index";

const raw = [makeALanguage, lexer, parser, evaluator, usingSpark, voiceIdea, voiceBackend, voiceBackendTwo];

export const blogs: Blog[] = raw.map((b) => ({
  ...b,
  slug: slugify(b.title),
}));
