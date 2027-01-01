// The note-facts gate (noteGrounding.ts): which claims in a note go back to the
// model, and which must not. The rows and the notes come from real runs. The
// PASSES cases matter as much as the FLAGS ones: they are true or harmless notes
// that look like a claim, and sending one back costs the run a round.

import test from "node:test";
import assert from "node:assert";
import { cardIncompleteReason } from "../curator.ts";
import { NO_REF, TRACK_COUNT, extractYears, makeGroundingGate, noteGroundingReason } from "../noteGrounding.ts";

// the wire shape: {track1: {...}, …}
const keyed = (tracks: unknown[]) =>
  Object.fromEntries(tracks.map((t, i) => [`track${i + 1}`, t]));

const ROWS: Record<string, any> = {
  nantes: {
    name: "Nantes",
    uri: "spotify:track:nantes",
    artists: [{ name: "Beirut" }],
    duration_ms: 248000,
    album: { name: "The Flying Club Cup", release_date: "2007-10-09", album_type: "album" },
  },
  apunk: {
    name: "A-Punk",
    uri: "spotify:track:apunk",
    artists: [{ name: "Vampire Weekend" }],
    duration_ms: 137000,
    album: { name: "Vampire Weekend", release_date: "2008-01-29", album_type: "album" },
  },
  blueridge: {
    name: "Blue Ridge Mountains",
    uri: "spotify:track:blueridge",
    artists: [{ name: "Fleet Foxes" }],
    duration_ms: 265000,
    album: { name: "Fleet Foxes", release_date: "2008-06-03", album_type: "album" },
  },
  manchild: {
    name: "Manchild",
    uri: "spotify:track:manchild",
    artists: [{ name: "Sabrina Carpenter" }],
    duration_ms: 213000,
    album: { name: "Man's Best Friend", release_date: "2025-08-29", album_type: "album" },
  },
  freebird: {
    name: "Free Bird",
    uri: "spotify:track:freebird",
    artists: [{ name: "Lynyrd Skynyrd" }],
    duration_ms: 548000,
    album: { name: "(Pronounced 'Leh-'nerd 'Skin-'nerd)", release_date: "1973-08-13", album_type: "album" },
  },
  stairway: {
    name: "Stairway to Heaven",
    uri: "spotify:track:stairway",
    artists: [{ name: "Led Zeppelin" }],
    duration_ms: 482000,
    album: { name: "Led Zeppelin IV", release_date: "1971-11-08", album_type: "album" },
  },
  layla: {
    name: "Layla",
    uri: "spotify:track:layla",
    artists: [{ name: "Derek & The Dominos" }],
    duration_ms: 313000,
    album: { name: "The Very Best of Eric Clapton", release_date: "2001-01-01", album_type: "album" },
  },
  mykonos: {
    name: "Mykonos",
    uri: "spotify:track:mykonos",
    artists: [{ name: "Fleet Foxes" }],
    duration_ms: 271000,
    album: { name: "Sun Giant", release_date: "2008-04-08", album_type: "album" },
  },
  sp1979: {
    name: "1979",
    uri: "spotify:track:sp1979",
    artists: [{ name: "The Smashing Pumpkins" }],
    duration_ms: 265000,
    album: { name: "Mellon Collie and the Infinite Sadness", release_date: "1995-10-23", album_type: "album" },
  },
  montand: {
    name: "La bicyclette",
    uri: "spotify:track:montand",
    artists: [{ name: "Yves Montand" }],
    duration_ms: 152000,
    album: { name: "Les plus belles chansons", release_date: "1964-01-01", album_type: "album" },
  },
  hanoch: {
    name: "Lo Yode'a Eich Lomar Lach",
    uri: "spotify:track:hanoch",
    artists: [{ name: "Shalom Hanoch" }],
    duration_ms: 300000,
    album: { name: "Line HaLayla", release_date: "1992-05-01", album_type: "album" },
  },
  vu69: {
    name: "What Goes On",
    uri: "spotify:track:vu69",
    artists: [{ name: "The Velvet Underground" }],
    duration_ms: 520000,
    album: { name: "1969: The Velvet Underground Live", release_date: "1974-09-01", album_type: "album" },
  },
  // a cache row written before the field expansion: no duration_ms at all
  stale: {
    name: "Some Old Row",
    uri: "spotify:track:stale",
    artists: [{ name: "A" }],
    album: { name: "Old Album", release_date: "1999-01-01" },
  },
  // Spotify occasionally returns duration_ms 0 — must behave like missing
  zerodur: {
    name: "Zero Length",
    uri: "spotify:track:zerodur",
    artists: [{ name: "A" }],
    duration_ms: 0,
    album: { name: "Zeroes", release_date: "2010-01-01", album_type: "album" },
  },
  // Rows for the album-position rule. They have no duration_ms, so the length
  // rule stays out of it.
  monochrome2: {
    name: "City Lights",
    uri: "spotify:track:monochrome2",
    artists: [{ name: "A" }],
    track_number: 2,
    album: { name: "MONOCHROME", release_date: "1980-01-01", album_type: "album", total_tracks: 8 },
  },
  monochrome1: {
    name: "City Lights",
    uri: "spotify:track:monochrome1",
    artists: [{ name: "A" }],
    track_number: 1,
    album: { name: "MONOCHROME", release_date: "1980-01-01", album_type: "album", total_tracks: 8 },
  },
  lightnup: {
    name: "Sunset Cruise",
    uri: "spotify:track:lightnup",
    artists: [{ name: "A" }],
    track_number: 4,
    album: { name: "LIGHT'N UP", release_date: "1982-01-01", album_type: "album", total_tracks: 8 },
  },
  ethnix: {
    name: "Track Three",
    uri: "spotify:track:ethnix",
    artists: [{ name: "Ethnix" }],
    track_number: 3,
    album: { name: "Ethnix", release_date: "1990-01-01", album_type: "album", total_tracks: 10 },
  },
  disquedor: {
    name: "Chanson Sept",
    uri: "spotify:track:disquedor",
    artists: [{ name: "A" }],
    track_number: 7,
    album: { name: "Disque d'or", release_date: "1992-01-01", album_type: "album", total_tracks: 14 },
  },
  pylon: {
    name: "Second Song",
    uri: "spotify:track:pylon",
    artists: [{ name: "A" }],
    track_number: 2,
    album: { name: "Pylon", release_date: "1980-01-01", album_type: "album", total_tracks: 12 },
  },
  arcrow: {
    name: "Funk Cut",
    uri: "spotify:track:arcrow",
    artists: [{ name: "A" }],
    track_number: 5,
    album: { name: "Whatever Works", release_date: "2001-01-01", album_type: "album", total_tracks: 10 },
  },
  // stale cache row: position halves missing entirely
  noposition: {
    name: "City Lights",
    uri: "spotify:track:noposition",
    artists: [{ name: "A" }],
    track_number: null,
    album: { name: "MONOCHROME", release_date: "1980-01-01", album_type: "album", total_tracks: null },
  },
  fillmore: {
    name: "Whipping Post",
    uri: "spotify:track:fillmore",
    artists: [{ name: "The Allman Brothers Band" }],
    track_number: 5,
    album: { name: "At Fillmore East (Deluxe Edition)", release_date: "1971-07-06", album_type: "album", total_tracks: 14 },
  },
  janebordeaux: {
    name: "איך אפשר",
    uri: "spotify:track:janebordeaux",
    artists: [{ name: "A" }],
    track_number: 2,
    album: { name: "ג'יין בורדו", release_date: "2014-12-17", album_type: "album", total_tracks: 11 },
  },
  montand1955: {
    name: "La vie en rose",
    uri: "spotify:track:montand1955",
    artists: [{ name: "A" }],
    track_number: 3,
    album: {
      name: "C'est si bon + 49 succès de Yves Montand (Chanson française)",
      release_date: "1955",
      album_type: "album",
      total_tracks: 50,
    },
  },
  salon: {
    name: "Apple",
    uri: "spotify:track:salon",
    artists: [{ name: "A" }],
    track_number: 11,
    album: { name: "Salon Music 2025", release_date: "2025-05-09", album_type: "compilation", total_tracks: 45 },
  },
  starisborn: {
    name: "Shallow",
    uri: "spotify:track:starisborn",
    artists: [{ name: "A" }],
    track_number: 12,
    album: { name: "A Star Is Born Soundtrack", release_date: "2018-10-05", album_type: "album", total_tracks: 34 },
  },
  reignexp: {
    name: "Raining Blood",
    uri: "spotify:track:reignexp",
    artists: [{ name: "A" }],
    track_number: 10,
    album: { name: "Reign In Blood (Expanded)", release_date: "1986-10-07", album_type: "album", total_tracks: 12 },
  },
  telex: {
    name: "Killer Cars",
    uri: "spotify:track:telex",
    artists: [{ name: "A" }],
    track_number: 5,
    album: { name: "High & Dry / Planet Telex", release_date: "1995-02-27", album_type: "single", total_tracks: 6 },
  },
  lz4deluxe: {
    name: "Stairway to Heaven - Remaster",
    uri: "spotify:track:lz4deluxe",
    artists: [{ name: "A" }],
    track_number: 4,
    album: {
      name: "Led Zeppelin IV (Deluxe Edition)",
      release_date: "1971-11-08",
      album_type: "album",
      total_tracks: 16,
    },
  },
};

const lookup = (ref: string) => ROWS[ref] ?? null;
const gTrack = (ref: string, note: string) => ({ ref, artist: "A", title: "T", note });
const gInput = (tracks: unknown[]) => ({ tracks: keyed(tracks) });

test("grounding FLAGS: 'six aching minutes' vs 4:08 (Nantes)", () => {
  const r = noteGroundingReason(
    gInput([gTrack("nantes", "A father's deathbed telegram turned into six aching minutes of Beirut's saddest brass")]),
    lookup
  );
  assert.match(String(r), /track 1/);
  assert.match(String(r), /six aching minutes/);
  assert.match(String(r), /4:08/);
  assert.match(String(r), /only facts your search results showed/);
});

test("grounding FLAGS: 'under two minutes' vs 2:17 (A-Punk) — direction beats the ±30s tolerance", () => {
  const r = noteGroundingReason(
    gInput([gTrack("apunk", "Under two minutes of pure sprint-outside-without-a-coat energy")]),
    lookup
  );
  assert.match(String(r), /under two minutes/i);
  assert.match(String(r), /2:17/);
});

test("grounding FLAGS: 'six minutes' vs 4:25 (Blue Ridge Mountains)", () => {
  const r = noteGroundingReason(
    gInput([gTrack("blueridge", "Six minutes of acoustic wind-down for the drive home")]),
    lookup
  );
  assert.match(String(r), /Six minutes/);
  assert.match(String(r), /4:25/);
});

test("grounding FLAGS: 'title track' when the album is not the title (Manchild)", () => {
  const r = noteGroundingReason(
    gInput([gTrack("manchild", "The album's title track, all swagger and strut")]),
    lookup
  );
  assert.match(String(r), /title track/);
  assert.match(String(r), /Man's Best Friend/);
});

test("grounding PASSES the run's one true duration note: 'over nine minutes' (Free Bird)", () => {
  const r = noteGroundingReason(
    gInput([gTrack("freebird", "Runs over nine minutes and earns every second of the climb")]),
    lookup
  );
  assert.strictEqual(r, null);
});

test("grounding PASSES a position claim inside the track (Stairway, 8:00 of 8:02)", () => {
  const r = noteGroundingReason(
    gInput([gTrack("stairway", "Page waits eight minutes before he even plugs into the solo")]),
    lookup
  );
  assert.strictEqual(r, null);
});

test("grounding PASSES the 'for two full minutes before' position form (Layla)", () => {
  const r = noteGroundingReason(
    gInput([gTrack("layla", "The slide answers Clapton for two full minutes before the piano coda")]),
    lookup
  );
  assert.strictEqual(r, null);
});

test("grounding PASSES a clock timestamp inside the track (Mykonos, 1:50 of 4:31)", () => {
  const r = noteGroundingReason(
    gInput([gTrack("mykonos", "Those horns kick in around 1:50 and rearrange the whole song")]),
    lookup
  );
  assert.strictEqual(r, null);
});

// The shown length is rounded to the second, so a track of 6:03.6 is shown as
// "6:04" — and a note repeating that must not be "past the end" of it.
test("grounding: a moment at the track's own shown length passes, one second later flags", () => {
  const rounded = { ...ROWS.stairway, duration_ms: 363600 };
  const check = (note: string) =>
    noteGroundingReason(gInput([gTrack("rounded", note)]), () => rounded);
  assert.strictEqual(check("The last chord finally lets go at 6:04"), null);
  assert.match(String(check("The last chord finally lets go at 6:05")), /only 6:04 long/);
});

test("grounding: 'title track' ignores a leading 'The', on either side", () => {
  const check = (name: string, album: string) =>
    noteGroundingReason(gInput([gTrack("x", "The title track, all swagger and strut")]), () => ({
      name,
      duration_ms: 200000,
      album: { name: album, release_date: "2020-01-01", album_type: "album" },
    }));
  assert.strictEqual(check("Vandalist", "THE VANDALIST"), null);
  assert.strictEqual(check("The Vandalist", "Vandalist"), null);
  // only the whole word "the", and the rest must still match
  assert.match(String(check("Vandalist", "The Vandals")), /title track/);
  assert.match(String(check("Me Park", "Theme Park")), /title track/);
});

// Spotify brackets the edition on the album and puts it after a dash on the song.
test("grounding: 'title track' ignores an edition after a dash, on either side", () => {
  const check = (name: string, album: string) =>
    noteGroundingReason(gInput([gTrack("x", "The title track, all swagger and strut")]), () => ({
      name,
      duration_ms: 200000,
      album: { name: album, release_date: "1979-01-01", album_type: "album" },
    }));
  for (const [name, album] of [
    ["We Are Family - 1995 Remaster", "We Are Family (1995 Remaster)"],
    ["Heroes - 2017 Remaster", "Heroes"],
    ["Abbey Road - Remastered 2009", "Abbey Road (Remastered)"],
    ["Harvest - Remastered Version", "Harvest"],
    ["Blue", "Blue - 40th Anniversary Deluxe Edition"],
    ["The Vandalist – Remastered", "Vandalist"],
  ] as const) {
    assert.strictEqual(check(name, album), null, `${name} | ${album}`);
  }
  for (const [name, album] of [
    // another song off the same remaster
    ["Lost in Music - 1995 Remaster", "We Are Family (1995 Remaster)"],
    // a take or a mix is not an edition, even a remastered one
    ["We Are Family - Live", "We Are Family"],
    ["We Are Family - Live / 1995 Remaster", "We Are Family"],
    ["We Are Family - Sure Is Pure Remix", "We Are Family"],
    // a tail that is part of the name
    ["Blue - Part 2", "Blue"],
    ["Blue - 1979", "Blue"],
  ] as const) {
    assert.match(String(check(name, album)), /title track/, `${name} | ${album}`);
  }
});

test("grounding: year rules — equal, off-by-one, and named-in-title all pass", () => {
  // faithfully repeating the shown year (the judge-definition floor)
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("hanoch", "This 1992 late-night ballad closes the bar")]), lookup),
    null
  );
  // ±1 absorbs reissue-date jitter
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("nantes", "A 2008 brass anthem for leaving town")]), lookup),
    null
  );
  // the "1979"-by-Smashing-Pumpkins class: the year IS the track's name
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("sp1979", "1979 bottles teenage boredom into one synth loop")]), lookup),
    null
  );
  // ...and the year appearing in the ALBUM name is a name too
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("vu69", "Cut live in 1969, all nerve and drone")]), lookup),
    null
  );
});

test("grounding: no ref, unknown ref, and null fields are all no-ops", () => {
  // no ref / the NO_REF sentinel — nothing to join against
  assert.strictEqual(
    noteGroundingReason(gInput([{ artist: "A", title: "T", note: "a 1955 postcard" }]), lookup),
    null
  );
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack(NO_REF, "a 1955 postcard")]), lookup),
    null
  );
  // ref the lookup does not know
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("nosuchref", "a 1955 postcard")]), lookup),
    null
  );
  // stale cache row: duration_ms missing, so the duration rule must not fire
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("stale", "Six aching minutes of tape hiss")]), lookup),
    null
  );
});

test("grounding FLAGS a year the shown metadata refutes (1955 vs 1964)", () => {
  const r = noteGroundingReason(
    gInput([gTrack("montand", "A 1955 postcard from the Left Bank in waltz time")]),
    lookup
  );
  assert.match(String(r), /"1955"/);
  assert.match(String(r), /1964/);
  assert.match(String(r), /track 1/);
});

test("grounding names the FIRST violating note by its track number", () => {
  const r = noteGroundingReason(
    gInput([
      gTrack("freebird", "Runs over nine minutes and earns every second of the climb"),
      gTrack("apunk", "Under two minutes of pure sprint energy"),
    ]),
    lookup
  );
  assert.match(String(r), /track 2/);
});

test("grounding: time-of-day clocks, '-minutes in' positions and idioms are not length claims", () => {
  // "2:00 AM" is a time of day — as a length it would flag against 4:25
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("blueridge", "A 2:00 AM confession in falsetto")]), lookup),
    null
  );
  // trailing "in" marks a position — 2:00 into an 8:02 track is fine, though
  // the ±30s length check would have flagged it
  assert.strictEqual(
    noteGroundingReason(
      gInput([gTrack("stairway", "Two minutes in, the recorders give way to guitar")]),
      lookup
    ),
    null
  );
  // "one more minute" is about the listener, not the track (would flag vs 2:17)
  assert.strictEqual(
    noteGroundingReason(
      gInput([gTrack("apunk", "One more minute of this and the night resets")]),
      lookup
    ),
    null
  );
});

test("grounding: 'around' + worded minutes is a LENGTH claim, and 0ms rows are no-ops", () => {
  // "around six minutes" approximates a length — off by 95s is still off
  assert.match(
    String(noteGroundingReason(gInput([gTrack("blueridge", "Around six minutes of slow burn")]), lookup)),
    /4:25/
  );
  // ...while "around" next to a CLOCK stays positional (see the Mykonos pass)
  // and a 0-duration row refutes nothing — not even a position claim
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("zerodur", "Those horns kick in around 1:50")]), lookup),
    null
  );
});

test("grounding FLAGS album-position claims the shown position refutes", () => {
  // "Opens" + the album name in the note, shown track 2 of 8
  const r1 = noteGroundingReason(
    gInput([gTrack("monochrome2", "Opens MONOCHROME in 1980 and stretches to nearly eight minutes")]),
    lookup
  );
  assert.match(String(r1), /track 2 of 8/);
  assert.match(String(r1), /only facts your search results showed/);
  // "Closes" + the album name, shown track 4 of 8
  assert.match(
    String(noteGroundingReason(gInput([gTrack("lightnup", "Closes LIGHT'N UP, 1982, nearly seven minutes")]), lookup)),
    /track 4 of 8/
  );
  // "Opening cut" + the word "album"
  assert.match(
    String(noteGroundingReason(gInput([gTrack("ethnix", "Opening cut off Ethnix's 1990 debut album")]), lookup)),
    /track 3 of 10/
  );
  // bare "opener" + the album name
  assert.match(
    String(noteGroundingReason(gInput([gTrack("disquedor", "1992's Disque D'or opener")]), lookup)),
    /track 7 of 14/
  );
  // the wrong-album form: the note names an album the row does NOT show, so
  // context comes from the "cut off ..." link, and the position still refutes
  assert.match(
    String(noteGroundingReason(gInput([gTrack("pylon", "Closing cut off Memories — under two and a half minutes")]), lookup)),
    /track 2 of 12/
  );
});

test("grounding PASSES album-position claims that are true, arc-talk, or unverifiable", () => {
  // a TRUE opener — same claim, row shows track 1 of 8
  assert.strictEqual(
    noteGroundingReason(
      gInput([gTrack("monochrome1", "Opens MONOCHROME in 1980 and stretches to nearly eight minutes")]),
      lookup
    ),
    null
  );
  // mixtape-arc language is the arc the prompt itself asks for — no album context
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("arcrow", "all whip-crack funk guitar to kick the tape awake")]), lookup),
    null
  );
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("arcrow", "opens the tape hands-up")]), lookup),
    null
  );
  // stale cache row: no track_number/total_tracks to verify against
  assert.strictEqual(
    noteGroundingReason(
      gInput([gTrack("noposition", "Opens MONOCHROME in 1980 and stretches to nearly eight minutes")]),
      lookup
    ),
    null
  );
  // "closer" with no album context at all: album name absent from the note
  // and no off/from/on within 3 tokens after the keyword
  assert.strictEqual(
    noteGroundingReason(
      gInput([gTrack("fillmore", "The marathon closer: 23:09 of Duane Allman trading licks with Dickey Betts")]),
      lookup
    ),
    null
  );
});

// ── when "opens" or "closer" is a claim about an album at all ──

test("grounding FLAGS 'opens their self-titled record' — record, LP, EP, debut and self-titled are album words (Jane Bordeaux, 2 of 11)", () => {
  const r = noteGroundingReason(
    gInput([
      gTrack(
        "janebordeaux",
        "Opens their self-titled 2014 record with the kind of jangly hook that should've traveled way beyond Israel"
      ),
    ]),
    lookup
  );
  assert.match(String(r), /track 2 of 11/);
});

test("grounding PASSES an album word outside the keyword's window ('closer … before the record runs out', Montand, 3 of 50)", () => {
  assert.strictEqual(
    noteGroundingReason(
      gInput([
        gTrack(
          "montand1955",
          "1955 closer that turns the last grey light pink before the record runs out"
        ),
      ]),
      lookup
    ),
    null
  );
});

test("grounding PASSES 'opens the tape' even when the row's album is named elsewhere in the note (Apple, 11 of 45)", () => {
  assert.strictEqual(
    noteGroundingReason(
      gInput([
        gTrack("salon", "The dance craze of the year, off her Salon Music 2025 era, opens the tape hands-up"),
      ]),
      lookup
    ),
    null
  );
});

test("grounding PASSES 'closes on an Oscar-winning duet' — a link word followed by a determiner is an idiom, not an album link (12 of 34)", () => {
  assert.strictEqual(
    noteGroundingReason(
      gInput([
        gTrack("starisborn", "The decade closes on an Oscar-winning duet built to empty out a room in silence"),
      ]),
      lookup
    ),
    null
  );
  // the existing wrong-album form (no determiner) must still flag
  assert.match(
    String(
      noteGroundingReason(
        gInput([gTrack("pylon", "Closing cut off Memories — under two and a half minutes")]),
        lookup
      )
    ),
    /track 2 of 12/
  );
});

test("grounding PASSES a link word that is about the sound, and still reads one that names an album", () => {
  const check = (note: string) => noteGroundingReason(gInput([gTrack("pylon", note)]), lookup);
  const sound = ["Opens on piano and a held breath", "Opens on Rhodes chords", "Closes on nothing but tape hiss", "Opener on brushed drums", "Pulls you closer on every chorus", "Gets closer from verse to verse"];
  for (const note of sound) assert.strictEqual(check(note), null, note);
  const album = ["Closing cut off evermore", "Closing cut off The Wall", "Closing track on The Earth Is Not a Cold Dead Place"];
  for (const note of album) assert.match(String(check(note)), /track 2 of 12/, note);
  // its own album is a claim in small letters too, as "folklore" is written
  for (const note of ["The opener on pylon", "The closer on pylon, all hush"]) assert.match(String(check(note)), /track 2 of 12/, note);
});

test("grounding PASSES a closer claim on a row whose album name carries an edition word ('Reign In Blood closer', Expanded, 10 of 12)", () => {
  assert.strictEqual(
    noteGroundingReason(
      gInput([
        gTrack("reignexp", "1986's Reign In Blood closer, thrash picking so relentless it barely pauses for air"),
      ]),
      lookup
    ),
    null
  );
});

test("grounding PASSES a bare 'opener'/'closer' whose album name is more than 3 tokens before it — that is the tape's arc (Killer Cars, 5 of 6)", () => {
  assert.strictEqual(
    noteGroundingReason(
      gInput([
        gTrack("telex", "Tucked on the High & Dry / Planet Telex single in 1995, a nervy little road-panic opener"),
      ]),
      lookup
    ),
    null
  );
  // the existing "1992's Disque D'or opener" flag must stay green — the
  // album name's last token ("or") is within the 3 tokens before the noun
  assert.match(
    String(noteGroundingReason(gInput([gTrack("disquedor", "1992's Disque D'or opener")]), lookup)),
    /track 7 of 14/
  );
});

test("grounding PASSES 'off Led Zeppelin IV, the slow-build closer' — the fourth measured false positive (Deluxe Edition, 4 of 16)", () => {
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("lz4deluxe", "Eight minutes off Led Zeppelin IV, the slow-build closer")]), lookup),
    null
  );
});

// ── the edges of the word windows ──

test("grounding PASSES a bare last-word coincidence, not the album name itself, before a noun-form keyword (Salon Music 2025, Disque d'or)", () => {
  // "2025" alone is the album name's last token, but "her 2025 closer" never
  // says "Salon Music 2025" — the name itself must be present, not just its
  // last word landing in the window by chance.
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("salon", "Her 2025 closer, hands-up and grinning")]), lookup),
    null
  );
  // normalize("Disque d'or") ends in the bare English word "or" — a
  // coincidence, not the album name.
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("disquedor", "half spoken or sung opener")]), lookup),
    null
  );
  // the real name, ending right where the noun starts, must still flag
  assert.match(
    String(noteGroundingReason(gInput([gTrack("disquedor", "1992's Disque D'or opener")]), lookup)),
    /track 7 of 14/
  );
});

test("grounding FLAGS 'Opens, side one of the record' — a comma glued to the keyword doesn't eat a window slot (Jane Bordeaux, 2 of 11)", () => {
  assert.match(
    String(
      noteGroundingReason(
        gInput([gTrack("janebordeaux", "Opens, side one of the record with a jangly hook")]),
        lookup
      )
    ),
    /track 2 of 11/
  );
});

test("grounding PASSES a link's cancelling determiner sitting one token past the 3-token window (Pylon, 'off their Reckoning')", () => {
  assert.strictEqual(
    noteGroundingReason(gInput([gTrack("pylon", "Closing cut here now off their Reckoning")]), lookup),
    null
  );
  // the identical link with no determiner must still flag
  assert.match(
    String(noteGroundingReason(gInput([gTrack("pylon", "Closing cut off Reckoning in a hush")]), lookup)),
    /track 2 of 12/
  );
});

test("grounding FLAGS an exact clock inside the old ±30s window (9:19 vs shown 9:08)", () => {
  // the model sees the row's length, so a clock claim must copy it: ±5s
  const r = noteGroundingReason(
    gInput([gTrack("freebird", "All 9:19 on the expanded Pronounced album, and it earns the fade")]),
    lookup
  );
  assert.match(String(r), /"9:19"/);
  assert.match(String(r), /9:08/);
});

// ── makeGroundingGate: the gate one run uses ──

// a complete, otherwise-clean card whose track 1 carries the note under test
const BAD_NOTE =
  "A father's deathbed telegram turned into six aching minutes of Beirut's saddest brass";
const gateCard = (note: string) => ({
  title: "t",
  vibe: "v",
  accent: "ember",
  tracks: keyed(
    Array.from({ length: TRACK_COUNT }, (_, i) =>
      i === 0
        ? { ref: "nantes", artist: "Beirut", title: "Nantes", note }
        : { ref: "none", artist: `Artist ${i}`, title: `Title ${i}`, note: `a fine pick ${i}` }
    )
  ),
});

function withWarnCapture<T>(fn: () => T): { result: T; warns: string[] } {
  const warns: string[] = [];
  const orig = console.warn;
  console.warn = (msg: unknown) => {
    warns.push(String(msg));
  };
  try {
    return { result: fn(), warns };
  } finally {
    console.warn = orig;
  }
}

test("gate: a violation bounces with the load-bearing 'grounding: ' prefix", () => {
  const gate = makeGroundingGate({ hard: cardIncompleteReason, lookup });
  assert.match(String(gate(gateCard(BAD_NOTE), { lastTurn: false })), /^grounding: /);
  // and a clean card passes straight through
  assert.strictEqual(
    gate(gateCard("Brass that swells like a tide coming in"), { lastTurn: false }),
    null
  );
});

test("gate: third violation is accepted and warned — and a NEW gate starts fresh", () => {
  const gate = makeGroundingGate({ hard: cardIncompleteReason, lookup });
  assert.match(String(gate(gateCard(BAD_NOTE), { lastTurn: false })), /^grounding: /);
  assert.match(String(gate(gateCard(BAD_NOTE), { lastTurn: false })), /^grounding: /);
  const third = withWarnCapture(() => gate(gateCard(BAD_NOTE), { lastTurn: false }));
  assert.strictEqual(third.result, null);
  assert.strictEqual(third.warns.length, 1);
  assert.match(third.warns[0]!, /grounding gate exhausted/);
  // per-run state: an exhausted gate must not bleed into the next run
  const fresh = makeGroundingGate({ hard: cardIncompleteReason, lookup });
  assert.match(String(fresh(gateCard(BAD_NOTE), { lastTurn: false })), /^grounding: /);
});

test("gate: the forced last turn accepts a grounding-only gap instead of killing the run", () => {
  const gate = makeGroundingGate({ hard: cardIncompleteReason, lookup });
  const { result, warns } = withWarnCapture(() => gate(gateCard(BAD_NOTE), { lastTurn: true }));
  assert.strictEqual(result, null);
  assert.strictEqual(warns.length, 1);
  assert.match(warns[0]!, /out of turns/);
  // the leniency did not burn a bounce — a later normal turn still corrects
  assert.match(String(gate(gateCard(BAD_NOTE), { lastTurn: false })), /^grounding: /);
});

test("gate: hard incompleteness always wins — no cap, no last-turn leniency", () => {
  const gate = makeGroundingGate({ hard: cardIncompleteReason, lookup });
  const hollow = { title: "t", vibe: "v", accent: "ember", tracks: {} };
  assert.match(String(gate(hollow, { lastTurn: true })), /no tracks/);
  // exhaust the grounding cap; hard gaps must still reject
  gate(gateCard(BAD_NOTE), { lastTurn: false });
  gate(gateCard(BAD_NOTE), { lastTurn: false });
  assert.match(String(gate(hollow, { lastTurn: false })), /no tracks/);
});

test("extractYears: canonical regex, bit-identical to the eval diagnostic's", () => {
  // evals/grounding.ts imports this exact function — selftest.ts asserts the
  // same boundaries there, so the two can only move together.
  assert.deepStrictEqual(extractYears("from 1971 to 2026, not 1799 or 20261"), ["1971", "2026"]);
});
