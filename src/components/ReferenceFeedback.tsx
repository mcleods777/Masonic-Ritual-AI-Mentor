import { normalize, type ComparisonResult } from "@/lib/text-comparison";

const styles = {
  wrong: "bg-transparent text-[#ffa8b8] font-bold",
  missing: "bg-transparent text-[#ffda78] font-semibold",
};

export default function ReferenceFeedback({ text, result }: {text: string; result: ComparisonResult}) {
  // Walk expected positions, not word values: repeated words can have different outcomes.
  const aligned = result.diffs.filter(diff => diff.type !== "extra");
  const positions = aligned.values();
  const words = text.split(/([\s.,;:!?()[\]{}"“”–—-]+)/).map((token, i) => {
    if (i % 2 || !token) return token;
    const count = normalize(token).split(/\s+/).filter(Boolean).length;
    const matches = Array.from({length: count}, () => positions.next().value);
    const error = matches.find(d => d?.type === "wrong" || d?.type === "missing")?.type;
    if (error !== "wrong" && error !== "missing") return token;
    return <mark key={i} data-error={error} className={styles[error]}
      aria-label={`${error === "wrong" ? "Said differently" : "Missed"}: ${token}`}>{token}</mark>;
  });
  return <>
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm my-2">
      {result.wrongWords > 0 && <span className={styles.wrong}>Said differently</span>}
      {result.missingWords > 0 && <span className={styles.missing}>Missed</span>}
    </div>
    <p className="text-base leading-7 text-zinc-200">{words}</p>
  </>;
}
