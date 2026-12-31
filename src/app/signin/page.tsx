import SignInForm from "./SignInForm";

/**
 * Sign-in page. Public (allowed through the middleware auth gate).
 * The form is a client component; the rest is server-rendered.
 */
export default function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; "signed-out"?: string }>;
}) {
  return (
    <main className="min-h-screen flex flex-col items-center justify-center bg-[#091626] text-[#fff4df] px-4 py-16">
      <div className="w-full max-w-md bg-[#102238] border border-[#967044] p-6 sm:p-9 shadow-xl">
        <div className="h-28 mb-6 bg-[url('/lodge-arch.svg')] bg-contain bg-center bg-no-repeat" aria-hidden="true" />
        <h1
          className="text-center text-2xl tracking-[0.09em] font-serif text-[#fff4df] text-balance mb-2"
          style={{ fontFamily: "Cinzel, serif" }}
        >
          MASONIC RITUAL MENTOR
        </h1>
        <p className="text-center text-sm text-slate-300 mb-7">
          Sign in to the pilot.
        </p>
        <SignInForm searchParamsPromise={searchParams} />
        <p className="mt-7 text-center text-sm text-slate-300 leading-relaxed">
          Pilot build. Access is limited to Brothers on the approved list.
        </p>
      </div>
    </main>
  );
}
