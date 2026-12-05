import type { RulesModel } from "./model";

import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { CONFIG_PATH, readConfigSync } from "./config";
import { isObject, isString, OrlyError } from "./model";
import { activeSpecs } from "./spec_lint";
import { saveDecision } from "./triggers";

export type NoteRequest = {
  quote: string;
  context?: string;
  spec?: string;
  trigger?: string;
  adr?: string;
  now: Date;
};

export type NoteResult = { spec?: string; trigger?: string; line: string };

const DISCOVERY = /^#{2}[ \t]+Discovery\b/;
const HEADING = /^[ \t]{0,3}(#{1,6})[ \t]/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const LINE_BREAK = /[\r\n]/;

// Append the owner's verbatim words to the Discovery section of the active
// spec (and record a signed trigger decision when --trigger is supplied).
export async function appendNote(model: RulesModel, root: string, request: NoteRequest): Promise<NoteResult> {
  const quote = request.quote.trim();
  if (!quote || LINE_BREAK.test(quote)) throw new OrlyError("a note is one non-empty line: the owner's words, verbatim");
  if (request.context !== undefined && (!request.context.trim() || LINE_BREAK.test(request.context))) throw new OrlyError("--context takes one non-empty line");
  if (request.trigger !== undefined && (!request.trigger.trim() || LINE_BREAK.test(request.trigger))) throw new OrlyError("--trigger takes one non-empty line");
  if (request.adr !== undefined && (!request.adr.trim() || LINE_BREAK.test(request.adr))) throw new OrlyError("--adr takes one non-empty line");

  const owner = ownerOf(model, root);
  const trigger = request.trigger?.trim();
  const adr = request.adr?.trim();
  const context = request.context?.trim();
  const line = formatNoteLine(owner, request.now, quote, context, trigger, adr);

  if (trigger) {
    saveDecision(root, { trigger, quote, ...(context ? { context } : {}), ...(adr ? { adr } : {}), recorded_at: request.now.getTime() });
  }

  const spec = resolveSpecPath(root, request.spec, Boolean(trigger));
  if (!spec) return { ...(trigger ? { trigger } : {}), line };

  const path = join(root, spec);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new OrlyError(`${spec} is not a spec file in this repository`);
  const text = readFileSync(path, "utf8");
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const at = insertionPoint(lines);
  if (at === undefined) throw new OrlyError(`${spec} has no "## Discovery" section; add the template's Discovery section first`);
  lines.splice(at, 0, line);
  await Bun.write(path, lines.join(newline));
  return { spec, ...(trigger ? { trigger } : {}), line };
}

function formatNoteLine(owner: string, now: Date, quote: string, context?: string, trigger?: string, adr?: string): string {
  const parts = [`- > Owner (${owner}, ${stampIstUtc(now)}): "${quote}"`];
  if (trigger) parts.push(`[trigger: ${trigger}]`);
  if (context) parts.push(`— context: ${context}`);
  if (adr) parts.push(`(ADR: ${adr})`);
  return parts.join(" ");
}

function resolveSpecPath(root: string, explicit: string | undefined, optional: boolean): string | undefined {
  if (explicit) return explicit;
  const specs = activeSpecs(root);
  if (specs.length === 1 && specs[0]) return specs[0];
  if (optional) return undefined;
  if (specs.length === 0) throw new OrlyError("no spec is active under docs/v*/active/; name one with --spec <PATH>");
  throw new OrlyError(`${specs.length} specs are active (${specs.join(", ")}); name one with --spec <PATH>`);
}

// The owner is named by a persona pack the repository selects, never guessed.
function ownerOf(model: RulesModel, root: string): string {
  const packs = readConfigSync(root)?.packs ?? [];
  for (const pack of packs) {
    const entry = model.packs[pack];
    if (isObject(entry) && isString(entry.owner)) return entry.owner;
  }
  throw new OrlyError(`no selected pack names an owner; add a persona pack that names one to packs in ${CONFIG_PATH}`);
}

// After the last non-blank line of Discovery, which ends at the next heading
// of its level or above; a heading inside a code fence ends nothing.
function insertionPoint(lines: string[]): number | undefined {
  let fence = "";
  let start: number | undefined;
  let last: number | undefined;
  for (const [index, line] of lines.entries()) {
    const marker = FENCE.exec(line)?.[1] ?? "";
    if (fence) {
      if (marker.startsWith(fence)) fence = "";
    } else if (marker) fence = marker;
    else if (start === undefined) {
      if (DISCOVERY.test(line)) start = last = index;
      continue;
    } else if ((HEADING.exec(line)?.[1]?.length ?? 7) <= 2) break;
    if (start !== undefined && line.trim()) last = index;
  }
  return last === undefined ? undefined : last + 1;
}

// Format deterministically as `MMM DD, YYYY: HH:MM AM/PM IST (HH:MM AM/PM UTC)`.
export function stampIstUtc(now: Date): string {
  const ist = partsFor(now, "Asia/Kolkata");
  const utc = partsFor(now, "UTC");
  return `${ist.month} ${ist.day}, ${ist.year}: ${ist.hour}:${ist.minute} ${ist.period} IST (${utc.hour}:${utc.minute} ${utc.period} UTC)`;
}

function partsFor(now: Date, timeZone: string): Record<"month" | "day" | "year" | "hour" | "minute" | "period", string> {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone, month: "short", day: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true,
  });
  const map = new Map(formatter.formatToParts(now).map((part) => [part.type, part.value]));
  return {
    month: map.get("month") ?? "",
    day: map.get("day") ?? "",
    year: map.get("year") ?? "",
    hour: map.get("hour") ?? "",
    minute: map.get("minute") ?? "",
    period: (map.get("dayPeriod") ?? "").toUpperCase(),
  };
}
