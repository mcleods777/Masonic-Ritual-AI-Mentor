import Link from "next/link";

export default function RetiredVoicesPage() {
  return (
    <main className="mx-auto max-w-lg px-6 py-12">
      <h1 className="text-2xl font-semibold">Voice cloning has been retired</h1>
      <p className="my-4">Rehearsals use standard voices. The app no longer reads or uploads saved voice samples. Existing browser copies have not been deleted.</p>
      <Link href="/practice" className="underline">Return to practice</Link>
    </main>
  );
}
