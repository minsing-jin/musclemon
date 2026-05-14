export default function DashboardPage() {
  return (
    <main className="min-h-screen flex flex-col items-center justify-start p-8">
      <div className="w-full max-w-lg">
        <p className="text-xs font-bold tracking-widest uppercase text-[#6ee7b7] mb-3">
          Musclemon
        </p>
        <h1 className="text-3xl font-bold text-[#e6fff4] leading-tight mb-1">
          Dashboard
        </h1>
        <p className="text-[rgba(183,247,214,0.6)] text-sm mb-6">
          Track your pet, workouts, and session history.
        </p>

        <section
          className="rounded-2xl p-5 mb-5"
          style={{
            background: 'rgba(8, 30, 23, 0.92)',
            border: '1px solid rgba(148, 255, 194, 0.45)',
          }}
        >
          <p className="text-xs font-bold tracking-widest uppercase text-[#6ee7b7] mb-3">
            Your Pet
          </p>
          <div className="flex items-center gap-4">
            <div
              className="w-14 h-14 flex items-center justify-center text-4xl rounded-2xl flex-shrink-0"
              style={{
                background:
                  'linear-gradient(135deg, rgba(52,211,153,0.22), rgba(110,231,183,0.08))',
                border: '1px solid rgba(148, 255, 194, 0.22)',
              }}
            >
              🐣
            </div>
            <div>
              <p className="text-lg font-bold text-[#e6fff4] m-0">Sproutling</p>
              <p className="text-sm text-[rgba(183,247,214,0.6)] m-0">
                Level 1 · 0 XP
              </p>
            </div>
          </div>
        </section>

        <section
          className="rounded-2xl p-5 mb-5"
          style={{
            background: 'rgba(5, 22, 17, 0.72)',
            border: '1px solid rgba(148, 255, 194, 0.22)',
          }}
        >
          <p className="text-xs font-bold tracking-widest uppercase text-[#6ee7b7] mb-3">
            Workout
          </p>
          <p className="text-[rgba(183,247,214,0.6)] text-sm m-0">
            No active workout. Start a session from the CLI hook or use the
            button below.
          </p>
        </section>
      </div>
    </main>
  );
}
