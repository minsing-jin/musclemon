import Link from 'next/link';

export default function FriendsPage() {
  return (
    <main className="min-h-screen flex flex-col items-center justify-start p-8">
      <div className="w-full max-w-lg">
        <p className="text-xs font-bold tracking-widest uppercase text-[#6ee7b7] mb-3">
          Musclemon
        </p>
        <h1 className="text-3xl font-bold text-[#e6fff4] leading-tight mb-1">
          Friends
        </h1>
        <p className="text-[rgba(183,247,214,0.6)] text-sm mb-6">
          Challenge friends to async pet battles.
        </p>

        <section
          className="rounded-2xl p-5 mb-5"
          style={{
            background: 'rgba(5, 22, 17, 0.72)',
            border: '1px solid rgba(148, 255, 194, 0.22)',
          }}
        >
          <p className="text-xs font-bold tracking-widest uppercase text-[#6ee7b7] mb-3">
            Your Friends
          </p>
          <p className="text-[rgba(183,247,214,0.6)] text-sm text-center py-3 m-0">
            No friends yet. Add someone to start battling!
          </p>
        </section>

        <div className="flex gap-3">
          <Link
            href="/dashboard"
            className="text-sm font-semibold text-[#34d399] no-underline hover:underline"
          >
            ← Dashboard
          </Link>
        </div>
      </div>
    </main>
  );
}
