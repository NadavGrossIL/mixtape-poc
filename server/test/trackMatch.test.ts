// Is this Spotify record the song on the card? (trackMatch.ts)

import test from "node:test";
import assert from "node:assert";
import {
  ARTIST_FLOOR,
  MATCH_THRESHOLD,
  artistScore,
  better,
  buildQueries,
  normalize,
  rank,
  similarity,
} from "../trackMatch.ts";

// ── normalize ────────────────────────────────────────────────

test("normalize strips diacritics, parentheticals, punctuation; & → and", () => {
  assert.strictEqual(normalize("Beyoncé"), "beyonce");
  assert.strictEqual(normalize("Time (Remastered 2011)"), "time");
  assert.strictEqual(normalize("Simon & Garfunkel"), "simon and garfunkel");
  assert.strictEqual(normalize("Don't Stop Me Now!"), "don t stop me now");
});

// ── similarity ───────────────────────────────────────────────

test("similarity: the same words are 1, the same song in another version 0.85", () => {
  assert.strictEqual(similarity("Dont Stop", "Don't Stop"), 1);
  assert.strictEqual(similarity("Don't You Forget About Me", "Don't You (Forget About Me)"), 1);
  assert.strictEqual(similarity("Time", "Time (Remastered)"), 0.85);
  assert.strictEqual(similarity("Hotel California", "Hotel California - Live"), 0.85);
});

test("similarity: two versions of one song are told by these words", () => {
  const versions = [
    "Live", "Mono", "Stereo", "Acoustic", "Demo", "Instrumental", "Unplugged", "Extended", "Stripped", "Sped Up",
    "Slowed", "Rerecorded", "Album Version", "Deluxe Edition", "Dub Remix", "2001 Mix", "Radio Edit",
    "Spotify Sessions", "Single", "Bonus Track", "From the Film",
  ];
  for (const version of versions) assert.strictEqual(similarity("Time - 2011 Remaster", `Time - ${version}`), 0.85, version);
});

test("similarity: token overlap ratio for partial matches, 0 for empty", () => {
  // "night moves" vs "night drives" — 1 common token of 2 → 0.5
  assert.strictEqual(similarity("night moves", "night drives"), 0.5);
  assert.strictEqual(similarity("", "anything"), 0);
  assert.strictEqual(similarity("abc", "xyz"), 0);
});

// ── artistScore ──────────────────────────────────────────────

test("artistScore: wrong artist scores 0 even when the title would be perfect", () => {
  // ARTIST_FLOOR exists exactly for this: covers/karaoke/same-name songs must
  // never fake-resolve on title alone.
  const s = artistScore([{ name: "Karaoke All Stars" }], "Adele");
  assert.strictEqual(s, 0);
  assert.ok(s < ARTIST_FLOOR);
});

test("artistScore: exact artist scores 1", () => {
  assert.strictEqual(artistScore([{ name: "Adele" }], "Adele"), 1);
});

test("artistScore: curated primary artist matches any of the item's artists", () => {
  const itemArtists = [{ name: "Tech N9ne" }, { name: "Krizz Kaliko" }];
  assert.strictEqual(artistScore(itemArtists, "Krizz Kaliko"), 1);
});

test("artistScore: curated 'X ft. Y' matches on primary artist X alone", () => {
  assert.strictEqual(
    artistScore([{ name: "Krizz Kaliko" }], "Krizz Kaliko ft. Tech N9ne"),
    1
  );
});

test("artistScore: empty artist list scores 0", () => {
  assert.strictEqual(artistScore([], "Adele"), 0);
  assert.strictEqual(artistScore(undefined, "Adele"), 0);
});

// ── buildQueries ─────────────────────────────────────────────

test("buildQueries: three strategies in order, field-filtered first", () => {
  const qs = buildQueries({ artist: "Adele", title: "Hello" });
  assert.deepStrictEqual(
    qs.map((x) => x.strategy),
    ["field", "plain", "normalized"]
  );
  assert.strictEqual(qs[0]!.q, 'artist:"Adele" track:"Hello"');
});

test('buildQueries: strips " from values in the field filter', () => {
  const qs = buildQueries({ artist: 'The "Fake" Band', title: 'Say "Hi"' });
  const field = qs.find((x) => x.strategy === "field")!;
  // only the four delimiting quotes survive — none from the values
  assert.strictEqual(field.q, 'artist:"The Fake Band" track:"Say Hi"');
  assert.strictEqual((field.q.match(/"/g) || []).length, 4);
});

test('buildQueries: "with" ends an artist\'s name, never a title', () => {
  const last = (artist: string, title: string) => buildQueries({ artist, title }).at(-1)!.q;
  assert.strictEqual(last("Sam Smith", "Stay With Me!"), "sam smith stay with me");
  assert.strictEqual(last("Billy Idol", "Dancing with Myself."), "billy idol dancing with myself");
  assert.strictEqual(last("Elton John with Kiki Dee", "Don't Go Breaking My Heart"), "elton john don t go breaking my heart");
  assert.strictEqual(last("Lizzo", "Special (with SZA)"), "lizzo special");
});

test("buildQueries: a letter is sent in one piece, whatever it is made of", () => {
  assert.strictEqual(buildQueries({ artist: "아이유", title: "밤편지!" }).at(-1)!.q, "아이유 밤편지");
});

test("buildQueries: drops empty and duplicate queries", () => {
  // already-normalized input: plain and normalized collapse to one query
  const qs = buildQueries({ artist: "adele", title: "hello" });
  const plain = qs.filter((x) => x.q === "adele hello");
  assert.strictEqual(plain.length, 1);
});

// ── rank / better ────────────────────────────────────────────

const ADELE_HELLO = {
  name: "Hello",
  uri: "spotify:track:adele",
  artists: [{ name: "Adele" }],
};
const KARAOKE_HELLO = {
  name: "Hello",
  uri: "spotify:track:karaoke",
  artists: [{ name: "Karaoke All Stars" }],
};

test("rank: the artist floor still gates, and bestAny records the near-miss", () => {
  const r = rank([KARAOKE_HELLO], { artist: "Adele", title: "Hello" }, "field");
  assert.strictEqual(r.best, null); // floor rejected it
  assert.ok(r.bestAny); // but it is remembered for honest logging
  assert.strictEqual(r.bestAny!.item.uri, "spotify:track:karaoke");
});

test("rank: picks the highest scorer that clears the floor", () => {
  const r = rank(
    [KARAOKE_HELLO, ADELE_HELLO],
    { artist: "Adele", title: "Hello" },
    "field"
  );
  assert.strictEqual(r.best!.item.uri, "spotify:track:adele");
  assert.strictEqual(r.best!.score, 1);
  assert.strictEqual(r.best!.strategy, "field");
});

test("better: keeps the higher score, tolerates nulls on either side", () => {
  const lo = { item: ADELE_HELLO, score: 0.4, strategy: "a" };
  const hi = { item: ADELE_HELLO, score: 0.9, strategy: "b" };
  assert.strictEqual(better(lo, hi), hi);
  assert.strictEqual(better(hi, lo), hi);
  assert.strictEqual(better(null, lo), lo);
  assert.strictEqual(better(lo, null), lo);
  assert.strictEqual(better(null, null), null);
});

// ── is this record the song on the card? ─────────────────────
//
// One table for every rule in trackMatch.ts. A row is the song as the curator
// wrote it, then the Spotify record: artist, title, artist, title. A new rule
// earns its place with a row here.

type Pair = [artist: string, title: string, recordArtist: string, recordTitle: string];

const SAME_SONG: Pair[] = [
  // spelling
  ["Fleetwood Mac", "Dont Stop", "Fleetwood Mac", "Don't Stop"],
  ["The Spinners", "Ill Be Around", "The Spinners", "I'll Be Around"],
  ["AC/DC", "TNT", "AC/DC", "T.N.T."],
  ["ACDC", "Thunderstruck", "AC/DC", "Thunderstruck"],
  ["Daft Punk", "Harder Better Faster Stronger", "Daft Punk", "Harder, Better, Faster, Stronger"],
  ["A$AP Rocky", "Praise the Lord", "ASAP Rocky", "Praise The Lord (Da Shine)"],
  ["Beatles", "Here Comes the Sun", "The Beatles", "Here Comes The Sun"],
  ["The Clash", "Rocking the Casbah", "The Clash", "Rock the Casbah"],
  // the same song in another version, or with its guests named
  ["Eagles", "Hotel California", "Eagles", "Hotel California - Live"],
  ["Eagles", "Hotel California - Live", "Eagles", "Hotel California - 2013 Remaster"],
  ["David Bowie", "Heroes", "David Bowie", "Heroes - Live"],
  ["Radiohead", "Creep", "Radiohead", "Creep - Live - 2009 Remaster"],
  ["Prince", "1999 (Edit)", "Prince", "1999 - 2019 Remaster"],
  ["Frank Sinatra", "Fly Me to the Moon (In Other Words)", "Frank Sinatra", "Fly Me To The Moon - Remastered"],
  ["Lil Nas X", "Old Town Road", "Lil Nas X", "Old Town Road (feat. Billy Ray Cyrus) - Remix"],
  ["Chris Brown", "Look at Me Now", "Chris Brown", "Look At Me Now feat. Lil Wayne & Busta Rhymes"],
  ["Pink Floyd", "Another Brick in the Wall", "Pink Floyd", "Another Brick in the Wall, Pt. 2"],
  ["Bruce Springsteen", "Thunder Road", "Bruce Springsteen & The E Street Band", "Thunder Road - Live"],
  ["Marília Mendonça", "Infiel", "Marília Mendonça", "Infiel - Ao Vivo"],
  ["Shlomo Artzi", "ירח", "Shlomo Artzi", "ירח - הופעה חיה"],
  ["Miles Davis", "So What - Take 1", "Miles Davis", "So What"],
  // words in brackets that the card writes without them, or leaves out
  ["Simple Minds", "Don't You Forget About Me", "Simple Minds", "Don't You (Forget About Me) - Remastered 2001"],
  ["Carpenters", "They Long to Be Close to You", "Carpenters", "(They Long To Be) Close To You"],
  ["Carpenters", "Close to You", "Carpenters", "(They Long To Be) Close To You"],
  // names that are only symbols
  ["!!!", "Must Be the Moon", "!!!", "Must Be the Moon"],
  ["Billie Eilish", "!!!!!!!", "Billie Eilish", "!!!!!!!"],
  ["XXXTENTACION", "$$$", "XXXTENTACION", "$$$"],
  ["Sigur Rós", "( )", "Sigur Rós", "( )"],
  // marks a word is written with or without
  ["Shlomo Artzi", "שָׁלוֹם", "Shlomo Artzi", "שלום"],
  ["Fairuz", "شُكْرًا", "Fairuz", "شكرا"],
  ["Rex", "I ❤️ You", "Rex", "I ❤ You"],
];

const DIFFERENT_SONG: Pair[] = [
  // another song by the same artist, sharing small words or holding the name
  ["The Beatles", "The Long and Winding Road", "The Beatles", "The Ballad of John and Yoko"],
  ["The Beatles", "Love Me Do", "The Beatles", "Love You To"],
  ["The Beatles", "Another Girl", "The Beatles", "Girl"],
  ["Radiohead", "The Quiet Hour", "Radiohead", "The Bends"],
  ["Kanye West", "Runaway", "Kanye West", "Run"],
  ["Sam Smith", "Stay With Me", "Sam Smith", "Stay"],
  ["Joni Mitchell", "Blue", "Joni Mitchell", "Blue Motel Room"],
  ["Joni Mitchell", "Blue", "Joni Mitchell", "Blue - Part 2"],
  ["Billy Idol", "Dancing with Myself", "Billy Idol", "Dancing"],
  // letters that only a mark tells apart
  ["Lata Mangeshkar", "दिल", "Lata Mangeshkar", "दूल"],
  ["Lata Mangeshkar", "दिल", "Lata Mangeshkar", "दुल"],
  ["Mr.Children", "ガラス", "Mr.Children", "カラス"],
  // names that are only symbols, and not the same ones
  ["XXXTENTACION", "$$$", "XXXTENTACION", "???"],
  ["!!!", "Heart of Hearts", "+/-", "Heart of Hearts"],
  // the right title by somebody else
  ["Sia", "Heat of the Moment", "Asia", "Heat of the Moment"],
  ["Air", "Playground Love", "Fairground Boys", "Playground Love"],
  ["Adele", "Hello", "The Adele Karaoke Band", "Hello"],
  ["Queen", "Bohemian Rhapsody", "Queen Tribute Band", "Bohemian Rhapsody"],
  ["The Rolling Stones", "Angie", "Rolling Stones Tribute", "Angie"],
  ["Coldplay", "Yellow", "Coldplay Covers", "Yellow"],
];

const matches = ([artist, title, recordArtist, recordTitle]: Pair) => {
  const record = { name: recordTitle, uri: "spotify:track:x", artists: [{ name: recordArtist }] };
  return (rank([record], { artist, title }, "field").best?.score ?? 0) >= MATCH_THRESHOLD;
};

test("the same song is matched however it is spelled, and whatever version Spotify has", () => {
  assert.deepStrictEqual(SAME_SONG.filter((pair) => !matches(pair)), []);
});

test("another song, or the song by another act, is never matched", () => {
  assert.deepStrictEqual(DIFFERENT_SONG.filter(matches), []);
});

test("rank: the plain record wins over another version, whichever comes first", () => {
  const record = (name: string) => ({ name, uri: name, artists: [{ name: "Johnny Cash" }] });
  const picked = rank([record("Hurt (Live)"), record("Hurt")], { artist: "Johnny Cash", title: "Hurt" }, "field");
  assert.strictEqual(picked.best!.item.name, "Hurt");
});

test("rank: a title that is too far off is still remembered for the log", () => {
  const girl = { name: "Girl", uri: "spotify:track:girl", artists: [{ name: "The Beatles" }] };
  const r = rank([girl], { artist: "The Beatles", title: "Another Girl" }, "field");
  assert.strictEqual(r.best, null);
  assert.strictEqual(r.bestAny!.item, girl);
});
