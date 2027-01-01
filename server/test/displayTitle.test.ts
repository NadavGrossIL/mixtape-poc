// The display-title rule (client/src/displayTitle.ts): words about the release
// ("Remastered 2013", "Mono") go, anything that says something about the
// recording stays, and a featured credit goes only when the artist line
// already names everyone in it.

import test from "node:test";
import assert from "node:assert";
import { displayTitle, listedAs } from "../../client/src/displayTitle.ts";

const cases: [string, string, string][] = [
  ["Cosmic Girl - Remastered 2013", "Jamiroquai", "Cosmic Girl"],
  ["Idle Moments - Rudy Van Gelder Edition / Remastered 1999", "Grant Green", "Idle Moments"],
  ["Harvest - 2009 Remaster", "Neil Young", "Harvest"],
  ["Higher Ground (Remastered 2000)", "Stevie Wonder", "Higher Ground"],
  ["Song (2003 Remaster) [feat. X]", "A, X", "Song"],
  ["Pet Sounds - Mono", "The Beach Boys", "Pet Sounds"],
  ["Just the Two of Us (feat. Bill Withers)", "Grover Washington, Jr., Bill Withers", "Just the Two of Us"],
  ["Just the Two of Us (feat. Bill Withers)", "Grover Washington, Jr.", "Just the Two of Us (feat. Bill Withers)"],
  ["Lovely Day - Live at the Apollo", "Bill Withers", "Lovely Day - Live at the Apollo"],
  ["So What (Live at Newport)", "Miles Davis", "So What (Live at Newport)"],
  ["Fast Car - Acoustic", "Tracy Chapman", "Fast Car - Acoustic"],
  ["Hey Ya! - Radio Edit", "Outkast", "Hey Ya! - Radio Edit"],
  ["All Too Well (Taylor's Version)", "Taylor Swift", "All Too Well (Taylor's Version)"],
  ["Take Me Home, Country Roads - Original Version", "John Denver", "Take Me Home, Country Roads - Original Version"],
  ["Song - 2015 Remix", "A", "Song - 2015 Remix"],
  ["Song (Part 1)", "A", "Song (Part 1)"],
  ["Remastered", "A", "Remastered"],
  ["1999 - 2019 Remaster", "Prince", "1999"],
  ["Song - Remastered 2011 (Mono)", "A", "Song"],
  // extra: diacritics and "&" fold; an edition that is a version stays
  ["Señor (feat. Beyoncé & Jay-Z)", "Shakira, Beyonce, JAY Z", "Señor"],
  ["Song - Deluxe Edition", "A", "Song"],
  ["Song - Live Edition", "A", "Song - Live Edition"],
  ["Song - Stereo Version", "A", "Song"],
  ["Song - Digitally Remastered", "A", "Song"],
];

for (const [input, artist, want] of cases) {
  test(`displayTitle: ${JSON.stringify(input)} by ${artist}`, () => {
    assert.strictEqual(displayTitle(input, artist), want);
  });
}

test("displayTitle never returns empty", () => {
  assert.strictEqual(displayTitle("(Remastered)", "A"), "(Remastered)");
  assert.strictEqual(displayTitle("", "A"), "");
});

test("listedAs names Spotify's title only when the display differs", () => {
  assert.strictEqual(listedAs("Harvest - 2009 Remaster", "Neil Young"), "Spotify lists it as: Harvest - 2009 Remaster");
  assert.strictEqual(listedAs("Fast Car - Acoustic", "Tracy Chapman"), undefined);
});
