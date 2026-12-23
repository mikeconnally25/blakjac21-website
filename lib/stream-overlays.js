/** Canonical OBS browser-source overlays for BLAKJAC21. */
export const STREAM_OVERLAYS = [
  {
    id: "bonus-hunt",
    category: "Stream",
    title: "Bonus hunt",
    description: "Live hunt stats, highlights, and bonus list while a hunt is active.",
    sourcePath: "/bonus-hunt/overlay/source.html",
    previewPath: "/bonus-hunt/overlay/",
    managePath: "/bonus-hunt/",
    obsWidth: 420,
    obsHeight: 600,
    demoQuery: "",
  },
  {
    id: "slot-stats",
    category: "Stream",
    title: "Now spinning",
    description:
      "Up to two opening slots with requester name and stats. Controlled from Bonus hunt admin.",
    sourcePath: "/slot-stats/overlay/source.html",
    previewPath: "/slot-stats/overlay/",
    managePath: "/bonus-hunt/",
    obsWidth: 450,
    obsHeight: 280,
    demoQuery: "",
  },
  {
    id: "bonus-hunt-50-50",
    category: "Stream",
    title: "Bonus hunt 50/50",
    description: "Blakjac21 side vs viewer requests pot and matchup.",
    sourcePath: "/bonus-hunt-50-50/overlay/source.html",
    previewPath: "/bonus-hunt-50-50/overlay/",
    managePath: "/bonus-hunt-50-50/",
    obsWidth: 1100,
    obsHeight: 320,
    demoQuery: "",
  },
  {
    id: "giveaways-active-chatters",
    category: "Chat",
    title: "Active chatters",
    description: "Scrolling list of viewers who chatted in the last 5 minutes.",
    sourcePath: "/giveaways/overlay/source.html",
    previewPath: "/giveaways/overlay/",
    managePath: "/giveaways/",
    obsWidth: 420,
    obsHeight: 520,
    demoQuery: "?demo=1",
  },
  {
    id: "one-v-one",
    category: "Games",
    title: "1v1 matchup",
    description: "Current 1v1 slots and UncCoin pot. Falls back to Average X when no 1v1 is drawn.",
    sourcePath: "/one-v-one/overlay/source.html",
    previewPath: "/one-v-one/overlay/",
    managePath: "/one-v-one/",
    obsWidth: 960,
    obsHeight: 360,
    demoQuery: "?demo=1",
  },
  {
    id: "average-x",
    category: "Games",
    title: "Average X head-to-head",
    description: "Two saved slots and each side’s average multiplier.",
    sourcePath: "/average-x/overlay/source.html",
    previewPath: "/average-x/overlay/",
    managePath: "/average-x/",
    obsWidth: 960,
    obsHeight: 360,
    demoQuery: "?demo=1",
  },
  {
    id: "average-x-round",
    category: "Games",
    title: "Average X — run the round",
    description: "Single-slot round tracker while Run the round is open.",
    sourcePath: "/average-x/round-overlay/source.html",
    previewPath: "/average-x/round-overlay/",
    managePath: "/average-x/",
    obsWidth: 480,
    obsHeight: 560,
    demoQuery: "?demo=1",
  },
];

export function buildStreamOverlayCatalog(origin) {
  const base = String(origin || "").replace(/\/$/, "") || "https://www.blakjac21.com";

  return STREAM_OVERLAYS.map((entry) => {
    const demo = entry.demoQuery || "";
    const sourceUrl = `${base}${entry.sourcePath}${demo}`;
    const liveSourceUrl = `${base}${entry.sourcePath}`;

    return {
      id: entry.id,
      category: entry.category,
      title: entry.title,
      description: entry.description,
      sourcePath: entry.sourcePath,
      previewPath: entry.previewPath,
      managePath: entry.managePath || null,
      obsWidth: entry.obsWidth,
      obsHeight: entry.obsHeight,
      sourceUrl,
      liveSourceUrl,
      previewUrl: `${base}${entry.previewPath}`,
      manageUrl: entry.managePath ? `${base}${entry.managePath}` : null,
    };
  });
}