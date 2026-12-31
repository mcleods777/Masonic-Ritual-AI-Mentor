import type { RitualSectionWithCipher } from './storage';
import { cleanRitualText } from './document-parser';

export function codedCue(line: RitualSectionWithCipher) {
  const code = line.cipherText?.trim();
  return code && code !== line.text.trim() && code !== cleanRitualText(line.text) ? code : '';
}

export function soloPassages(script: RitualSectionWithCipher[], role: string | null) {
  const passages: { start: number; indices: number[]; words: number; cue: number | null }[] = [];
  if (!role) return passages;
  let previous: number | null = null;
  script.forEach((line, index) => {
    if (!line.speaker) return;
    const text = cleanRitualText(line.text);
    if (!text) return;
    if (line.speaker === role) {
      let group = passages.at(-1);
      if (!group || previous === null || script[previous].speaker !== role ||
          script[group.start].sectionName !== line.sectionName || script[group.start].degree !== line.degree) {
        group = { start: index, indices: [], words: 0, cue: previous !== null && script[previous].speaker !== role ? previous : null };
        passages.push(group);
      }
      group.indices.push(index);
      group.words += text.split(/\s+/).length;
    }
    previous = index;
  });
  return passages;
}
