import type { Craft } from "@/lib/types";
import { slugify } from "@/lib/utils";
import stickers from "./stickers/index";
import paint from "./paint/index";

const raw = [stickers, paint];

export const crafts: Craft[] = raw.map((c) => ({
  ...c,
  slug: slugify(c.title),
}));
