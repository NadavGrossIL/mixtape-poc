import { useEffect, useRef } from "react";
import {
  DndContext,
  closestCenter,
  KeyboardCode,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import TrackRow from "./TrackRow";
import { dragAnnouncements, sortableId, spotifySearchUrl, trackId, type ReplacedSong } from "../card";
import { incomingSongs } from "../refineRun";
import { type AdjustLogLine, type Track } from "../types";

// On a touch screen only the row's grip (⋮⋮) drags, and at once, after 4px
// of movement so a tap stays a tap. The rest of the row is a link and a
// scroll surface: a hold-to-drag there was undiscoverable, and on iOS a long
// press on a link opens Safari's link preview instead. The check lives in
// the activator rather than in a second sensor because dnd-kit keeps one
// handler per event name (the last sensor's), so two TouchSensors would
// silently replace each other.
class GripTouchSensor extends TouchSensor {
  static override activators = [
    {
      eventName: "onTouchStart" as const,
      handler: (
        ...args: Parameters<(typeof TouchSensor.activators)[number]["handler"]>
      ) => {
        const target = args[0].nativeEvent.target;
        return (
          target instanceof Element &&
          target.closest("[data-grip]") !== null &&
          TouchSensor.activators[0]!.handler(...args)
        );
      },
    },
  ];
}

// no rows traced (the share page, and no highlight)
const NO_KEYS: readonly string[] = [];

// The card's sortable track list: the drag sensors, the drop handler, the
// click-after-drop guard, and putting focus back on a row a keyboard drop
// moved or a keyboard replace changed. The reorder itself is App's
// (`onReorder`, with sortableIds); this only says which row went where.
//
// The refocus effect depends on three things staying true: this component
// stays mounted across a reorder, every reorder hands it a new `tracks`
// array, and `.track-list`'s direct children are the rows, each with its
// song link (the row's keyboard handle) in `.track-title`.
export default function TrackList({
  tracks,
  accentInk,
  editable,
  adjusting,
  swapping,
  fresh,
  incoming,
  replaced = [],
  onReorder,
  onSwap,
  jam,
  nowAt = -1,
  nextAt = -1,
  onOpenLink,
  onClearNow,
  traced = NO_KEYS,
  onTrace,
  provenanceOf,
  sourceOf,
}: {
  tracks: Track[];
  accentInk: string;
  editable: boolean;
  adjusting: boolean;
  swapping: number | null;
  // identities (card.ts trackId) of the songs the last refine put here
  fresh: string[];
  // a typed refine's change lines so far (useRefine's log): each row whose
  // place one names shows what is replacing it
  incoming: AdjustLogLine[];
  // the song each of those replaced (card.ts replacedSongs), by identity
  replaced?: ReplacedSong[];
  onReorder: (activeId: string, overId: string) => void;
  onSwap: (i: number, t: Track) => void;
  // a jam card: every row gets its play-this-song links
  jam: boolean;
  // a jam card's now-playing and up-next rows (useJamNow), and what a
  // row's link press and its NOW tag's clear do; passed through to the rows
  nowAt?: number;
  nextAt?: number;
  onOpenLink?: (i: number, t: Track) => void;
  onClearNow?: () => void;
  // the run panel's linked hover (App's highlight, 2026-11-29): the rows to
  // mark, a row's own hover (its key, or null on leave), and each song's
  // provenance line for a screen reader. Inert on the share page.
  traced?: readonly string[];
  onTrace?: (key: string | null) => void;
  provenanceOf?: (key: string, artist: string) => string | null;
  // each song's visible source line, while "How it was made" is open (App)
  sourceOf?: (key: string) => string | null;
}) {
  // drag-to-reorder: with a mouse the whole row is the drag surface, active
  // after 8px (a click still opens Spotify); on touch only the grip drags
  // (GripTouchSensor), so a swipe anywhere else scrolls the page.
  // Keyboard: the row's song link carries dnd-kit's instructions ("press
  // space bar to pick up"), so Space on it picks up, arrows move, Space drops,
  // Escape cancels. Enter is taken out of the start keys — on a link Enter opens the
  // song, and dnd-kit's default would have made it pick the row up instead.
  // It stays an end key: mid-drag it drops (and dnd-kit swallows the key)
  // rather than opening the link with the row still in the air.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(GripTouchSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: {
        start: [KeyboardCode.Space],
        cancel: [KeyboardCode.Esc],
        end: [KeyboardCode.Space, KeyboardCode.Enter, KeyboardCode.Tab],
      },
    })
  );
  const justDragged = useRef(false);
  // the row to focus once the card with its change renders: where a keyboard
  // drop landed (see onDragEnd), or the row a keyboard replace was pressed on
  const refocusRowRef = useRef<number | null>(null);
  const trackListRef = useRef<HTMLUListElement | null>(null);

  useEffect(() => {
    const i = refocusRowRef.current;
    if (i === null || swapping !== null) return;
    refocusRowRef.current = null;
    // the changed row is a new element, so its focus fell to the page; if it is
    // anywhere else, the visitor has moved on
    if (document.activeElement !== document.body) return;
    trackListRef.current?.children[i]
      ?.querySelector<HTMLElement>(".track-title a")
      ?.focus();
  }, [tracks, swapping]);

  const onDragEnd = ({ active, over, activatorEvent }: DragEndEvent) => {
    // the click that follows a drop must not open the track
    justDragged.current = true;
    setTimeout(() => (justDragged.current = false), 0);
    if (over && active.id !== over.id) {
      // A keyboard drop must leave focus on the row that moved (its link). Row keys are
      // positional (sortableId), so the moved row remounts and focus falls to
      // the page — dnd-kit's own focus restore looks the row up by its old,
      // now-gone id. arrayMove puts it at `over`'s index.
      if (activatorEvent instanceof KeyboardEvent) {
        refocusRowRef.current = tracks.map(sortableId).indexOf(over.id as string);
      }
      // dnd-kit's UniqueIdentifier is string | number; ours are always the
      // sortableId strings handed to SortableContext below
      onReorder(active.id as string, over.id as string);
    }
  };

  // computed here, not in each row, so a row gets the song or null and
  // nothing else about the run
  const replacements = incomingSongs(incoming, tracks);

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={{ announcements: dragAnnouncements(tracks) }}
    >
      <SortableContext
        items={tracks.map(sortableId)}
        strategy={verticalListSortingStrategy}
      >
        {/* a typed refine in flight: every row is a candidate, so the list
            itself shows it is being worked on (card.css .is-refining). A
            replace marks only its own row (TrackRow's `replacing`). */}
        <ul
          className={"track-list" + (adjusting && swapping === null ? " is-refining" : "")}
          ref={trackListRef}
        >
          {tracks.map((t, i) => (
            <TrackRow
              key={sortableId(t, i)}
              id={sortableId(t, i)}
              t={t}
              index={i}
              accentInk={accentInk}
              editable={editable}
              adjusting={adjusting}
              replacing={swapping === i}
              fresh={fresh.includes(trackId(t))}
              was={replaced.find((r) => r.id === trackId(t))?.was ?? null}
              incoming={replacements[i] ?? null}
              href={
                t.resolved && t.spotifyUrl ? t.spotifyUrl : spotifySearchUrl(t)
              }
              justDragged={justDragged}
              onSwap={(byKeyboard) => {
                if (byKeyboard) refocusRowRef.current = i;
                onSwap(i, t);
              }}
              jam={jam}
              now={i === nowAt ? "now" : i === nextAt ? "next" : null}
              onOpenLink={() => onOpenLink?.(i, t)}
              onClearNow={onClearNow}
              traced={traced.includes(trackId(t))}
              traceKey={trackId(t)}
              onTrace={onTrace ? (on) => onTrace(on ? trackId(t) : null) : undefined}
              provenance={provenanceOf?.(trackId(t), t.artist) ?? null}
              source={sourceOf?.(trackId(t)) ?? null}
            />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}
