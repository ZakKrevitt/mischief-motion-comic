/**
 * Image model calls on OpenRouter: a comic page from a text prompt, for when you have no page
 * to start from, or an edit of an existing panel (removing its lettering, see scripts/clean.ts).
 *
 * Uses the chat completions endpoint with image output:
 *   POST /api/v1/chat/completions  { model, messages, modalities: ["image", "text"], image_config: { aspect_ratio } }
 *   -> choices[0].message.images[0].image_url.url  (a data: URL)
 */

import { OPENROUTER_BASE_URL, toImageUrl } from "../mischief.ts";

export const DEFAULT_IMAGE_MODEL = "google/gemini-3-pro-image-preview";
/** Added to every prompt: image models sometimes paint letterbox bars inside the frame. */
export const FULL_BLEED = "Full-bleed: the picture fills the whole frame edge to edge, with no borders, no frame and no black bars.";

export const ASPECT_RATIOS = ["3:4", "2:3", "1:1", "4:5", "16:9"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export interface StillResult {
  bytes: Uint8Array;
  mime: string;
  costUsd: number | null;
  model: string;
}

export async function makeStill(
  prompt: string,
  opts: {
    model?: string;
    apiKey?: string;
    baseUrl?: string;
    aspectRatio?: AspectRatio;
    /** A style reference image (path, URL or bytes). */
    reference?: string | Uint8Array;
    /** An image to edit as the prompt says (path, URL or bytes), for example to remove lettering. */
    edit?: string | Uint8Array;
    /** Add the full-bleed line (default true). Off for comic pages, whose gutters and borders are wanted. */
    fullBleed?: boolean;
  } = {},
): Promise<StillResult> {
  const apiKey = opts.apiKey ?? process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set. Copy .env.example to .env and add your key.");
  const model = opts.model ?? DEFAULT_IMAGE_MODEL;
  const aspect_ratio = opts.aspectRatio ?? "3:4";
  const bleed = opts.fullBleed === false ? "" : `\n\n${FULL_BLEED}`;
  // One paid call. Not retried automatically.
  const res = await fetch(new URL("/api/v1/chat/completions", opts.baseUrl ?? OPENROUTER_BASE_URL), {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-Title": "mischief-motion-comic" },
    body: JSON.stringify({
      model,
      messages: [{
        role: "user",
        content: opts.edit
          ? [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: await toImageUrl(opts.edit) } },
            ]
          : opts.reference
          ? [
              { type: "text", text: `${prompt}${bleed}\n\nMatch the drawing style of the attached reference image. Do not copy its scene or characters.` },
              { type: "image_url", image_url: { url: await toImageUrl(opts.reference) } },
            ]
          : `${prompt}${bleed}`,
      }],
      modalities: ["image", "text"],
      image_config: { aspect_ratio },
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${text.slice(0, 500)}`);
  const body = JSON.parse(text);
  const url: string | undefined = body?.choices?.[0]?.message?.images?.[0]?.image_url?.url;
  const match = url?.match(/^data:(image\/[a-z+]+);base64,(.+)$/);
  if (!match) throw new Error(`No image in the response from ${model}. Reply was: ${String(body?.choices?.[0]?.message?.content ?? "").slice(0, 300)}`);
  return {
    bytes: new Uint8Array(Buffer.from(match[2]!, "base64")),
    mime: match[1]!,
    costUsd: typeof body?.usage?.cost === "number" ? body.usage.cost : null,
    model,
  };
}
