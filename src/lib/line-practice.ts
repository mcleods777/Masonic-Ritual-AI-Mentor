import { normalize, type ComparisonResult } from './text-comparison';

// Keep actual speech, never insert an unspoken reference word into a score.
export function resumePoint(spoken: string, result: ComparisonResult) {
  const words = normalize(spoken).split(/\s+/).filter(Boolean);
  let heard = 0, expected = 0;
  let point: { prefix: string; offset: number } | null = null;
  for (const diff of result.diffs) {
    if (diff.type !== 'missing') heard++;
    if (diff.type !== 'extra') expected++;
    if (['correct','phonetic_match','fuzzy_match'].includes(diff.type) && heard <= words.length) {
      point = { prefix: words.slice(0, heard).join(' '), offset: expected };
    }
  }
  return point && point.offset < result.totalWords ? point : null;
}

// Walk authored tokens in order. A dotted name may occupy several cue slots;
// later abbreviations must not change the boundary of an earlier phrase.
export function chunkCue(code: string, chunks: string[], part: number, together: boolean) {
  const tokens = code.trim().split(/\s+/);
  let cursor = 0;
  let start = 0;
  for (let i = 0; i <= part && i < chunks.length; i++) {
    if (i === (together ? part - 1 : part)) start = cursor;
    for (const word of chunks[i].split(/\s+/)) {
      const initials = word.match(/^[a-z](?:\.[a-z])+\.?[,;:]?$/i)
        ? word.toLowerCase().match(/[a-z]/g) : null;
      const separate = initials?.every((letter, j) =>
        tokens[cursor + j]?.toLowerCase().replace(/[^a-z]/g, '') === letter);
      cursor += initials && separate ? initials.length : 1;
    }
  }
  return tokens.slice(start, part === chunks.length - 1 ? undefined : cursor).join(' ');
}

// Only subdivide oversized sentences, and only at spoken pauses.
function phraseChunks(sentence: string) {
  const words = sentence.split(' ');
  if (words.length <= 40) return [sentence];
  const phrases: string[] = [];
  let start = 0;
  for (let end = 7; end <= words.length - 7; end++) {
    if (end - start < 7 || !/[,;:][”’"')\]]*$/.test(words[end - 1])) continue;
    // Include short trailing qualifiers but don't cut into a rapid list.
    if (/,$/.test(words[end - 1])) {
      const next = words.slice(end, end + 6).findIndex(w => /[,;:]$/.test(w));
      if (next >= 3) end += next + 1;
    }
    if (words.length - end < 7) break;
    phrases.push(words.slice(start, end).join(' '));
    start = end;
  }
  phrases.push(words.slice(start).join(' '));
  return phrases;
}

export function splitLine(text: string) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 40) return words.length ? [words.join(' ')] : [];
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < words.length; i++) {
    const word = words[i].replace(/[”’"')\]]+$/, '');
    if (!/[.!?]$/.test(word)) continue;
    if (/^(?:mr|mrs|ms|dr|br|bro|prof|rev|st|jr|sr|no|etc|(?:[a-z]\.)*[a-z])\.$/i.test(word)) continue;
    parts.push(words.slice(start, i + 1).join(' '));
    start = i + 1;
  }
  if (start < words.length) parts.push(words.slice(start).join(' '));
  return parts.flatMap(phraseChunks);
}
