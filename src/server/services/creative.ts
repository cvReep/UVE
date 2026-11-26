// Creative provider: Claude when ANTHROPIC_API_KEY is configured, otherwise the
// built-in heuristic engine. Every result says which one produced it, so the UI
// can label suggestions honestly ("model" vs "heuristic").
import Anthropic from '@anthropic-ai/sdk';
import {jsonSchemaOutputFormat} from '@anthropic-ai/sdk/helpers/json-schema';
import {config} from '../config';
import type {Brief, Platform, ProvenanceSource, TimelineWord} from '../../shared/types';
import {hookTitleVariants, postCopy, type PostCopy} from '../../shared/engine/copy';

export interface CreativeStatus {provider: 'claude' | 'heuristic'; model?: string; note: string}

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic({apiKey: config.anthropicKey}));

export function creativeStatus(): CreativeStatus {
  return config.anthropicKey
    ? {provider: 'claude', model: config.claudeModel, note: `Creative suggestions from ${config.claudeModel}; analysis numbers are always measured locally.`}
    : {provider: 'heuristic', note: 'Built-in rule-based creative engine. Add ANTHROPIC_API_KEY to .env for model-written hooks and post copy.'};
}

const SYSTEM = `You are a senior short-form video editor and copywriter with restrained, contemporary taste.
Write original copy only — never reuse or imitate the wording, branding or titles of any reference video.
Prefer specific, concrete language over hype. No clickbait promises the video doesn't deliver. No emojis unless the brief's tone calls for them.`;

async function ask<T>(prompt: string, schema: Parameters<typeof jsonSchemaOutputFormat>[0]): Promise<T | null> {
  try {
    const res = await getClient().beta.messages.parse({
      model: config.claudeModel,
      max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: {effort: 'low', format: jsonSchemaOutputFormat(schema)},
      system: SYSTEM,
      messages: [{role: 'user', content: prompt}],
    } as never) as unknown as {stop_reason: string; parsed_output: T | null};
    if (res.stop_reason === 'refusal') return null;
    return res.parsed_output;
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) console.warn('[creative] Invalid ANTHROPIC_API_KEY — using heuristic engine.');
    else if (err instanceof Anthropic.RateLimitError) console.warn('[creative] Rate limited — using heuristic engine for this request.');
    else if (err instanceof Anthropic.APIError) console.warn(`[creative] API error ${err.status} — using heuristic engine.`);
    else console.warn('[creative] Request failed — using heuristic engine.', (err as Error).message);
    return null;
  }
}

const briefText = (b: Brief) => `Brief — title: ${b.title || '(none)'}; audience: ${b.audience || '(unspecified)'}; purpose: ${b.purpose || '(unspecified)'}; tone: ${b.tone}; platform: ${b.platform}; content type: ${b.contentType}; CTA: ${b.ctaText}; constraints: ${b.constraints}`;

export async function hookTitles(lines: string[], brief: Brief, n = 3): Promise<{titles: string[]; source: ProvenanceSource}> {
  const heuristic = hookTitleVariants(lines, brief, n);
  if (!config.anthropicKey || !lines.length) return {titles: heuristic, source: 'heuristic'};
  const out = await ask<{titles: string[]}>(
    `${briefText(brief)}\n\nStrongest spoken lines from the creator's own footage, best first:\n${lines.slice(0, 6).map((l, i) => `${i + 1}. ${l}`).join('\n')}\n\nWrite ${n} distinct on-screen hook titles (3–7 words each) for the first 2 seconds. Each should make the premise clear with sound off. Vary the angle: one question, one bold statement, one specific detail.`,
    {type: 'object', properties: {titles: {type: 'array', items: {type: 'string'}}}, required: ['titles'], additionalProperties: false},
  );
  const titles = out?.titles?.map((t) => t.trim()).filter(Boolean).slice(0, n);
  return titles?.length ? {titles, source: 'model'} : {titles: heuristic, source: 'heuristic'};
}

export async function writePostCopy(platform: Platform, brief: Brief, words: TimelineWord[], hookTitle: string, measured: {label: string; evidence: string} | null, attribution: string[]): Promise<PostCopy & {source: ProvenanceSource}> {
  const base = postCopy(platform, brief, words, hookTitle, measured, attribution);
  if (!config.anthropicKey) return {...base, source: 'heuristic'};
  const transcript = words.map((w) => w.text).join(' ').slice(0, 6000);
  const out = await ask<{title: string; description: string; caption: string; hashtags: string[]}>(
    `${briefText(brief)}\n\nPlatform: ${platform}. On-screen hook title: "${hookTitle}".\nTranscript of the cut:\n"""${transcript}"""\n\nWrite: a title (${platform === 'youtube' ? '≤ 90' : '≤ 70'} chars), a description (2–4 short paragraphs for YouTube, 1–2 for Instagram), an Instagram-style caption (hook line, one-sentence value, CTA), and 3–8 relevant hashtags without spaces. Ground everything in what is actually said.`,
    {type: 'object', properties: {title: {type: 'string'}, description: {type: 'string'}, caption: {type: 'string'}, hashtags: {type: 'array', items: {type: 'string'}}}, required: ['title', 'description', 'caption', 'hashtags'], additionalProperties: false},
  );
  if (!out) return {...base, source: 'heuristic'};
  const credit = attribution.length ? `\n\nCredits: ${attribution.join('; ')}` : '';
  return {
    ...base,
    title: out.title,
    description: out.description + credit,
    caption: out.caption + (platform === 'instagram-reels' ? `\n\n${out.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ')}` : '') + credit,
    hashtags: out.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)),
    source: 'model',
  };
}
