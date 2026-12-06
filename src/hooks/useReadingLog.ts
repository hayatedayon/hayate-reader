// 本を読んでいた時間と、読み終えた回を、読書の記録に足す。
//
// 何を数えるか (操作の間の上限、前半へ戻ったときだけ次の読み終えた回、日付の決め方) は
// ../reader/readingLog.ts にある。このフックは、窓の操作とフォーカスを見て、貯めて、書く。
//
// 書き方は読書位置 (./useReadingState.ts) と違う。位置は 0.5 秒まとめでページごとに置き換えるが、
// 時間は増えた分を Rust 側が足す (reading_log.rs)。1 分に 1 回ほどでよく、本を替える・窓を後ろへ回す・
// 隠す・閉じるときは待たずに書く。書けなかった分は覚えておき、次の機会にまた送る。
// 読書の邪魔はしない。書けなくても、本は読める。

import { useCallback, useEffect, useRef } from "react";
import { useSaveFeedback } from "./useSaveFeedback";
import type { ReaderError } from "../i18n/errors";
import { recordReading, type ReadingLogDelta } from "../api";
import type { OpenedBook } from "../reader/readingState";
import {
  FLUSH_AFTER_MS,
  STOPPED,
  localDay,
  observePosition,
  operate,
  pause,
  resume,
  startTracking,
  type Clock,
  type FinishTracker,
} from "../reader/readingLog";

const ignoreFailure = () => {};
/** 書けないまま貯める送り分の数。これを超えたら古いものから落とす (書き込み先がずっと使えないとき) */
const MAX_UNSENT = 200;

interface Session {
  book: OpenedBook;
  tracker: FinishTracker;
  clock: Clock;
  /** 秒に満たない端数 (ミリ秒) */
  carryMs: number;
  /** 貯めている分の日付 */
  day: string | null;
  seconds: number;
  chars: number;
  finishes: { at: string; day: string }[];
  /** 最後に Rust 側へ送った `restarted` */
  sentRestarted: boolean;
}

function hasPending(s: Session): boolean {
  return s.seconds > 0 || s.chars > 0 || s.finishes.length > 0 || s.tracker.restarted !== s.sentRestarted;
}

export function useReadingLog(onSaveFailed: (error: ReaderError) => void = ignoreFailure) {
  const { failed, saved } = useSaveFeedback(onSaveFailed);
  const sessionRef = useRef<Session | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** まだ Rust 側が受け取っていない送り分 */
  const unsentRef = useRef<ReadingLogDelta[]>([]);
  /** 送っている最中のもの。閉じる前に終わるのを待つ */
  const sendingRef = useRef<Promise<void>>(Promise.resolve());

  const busyRef = useRef(false);

  const send = useCallback(() => {
    if (busyRef.current) return; // 送っている最中のものが、後から足された分も続けて送る
    busyRef.current = true;
    sendingRef.current = (async () => {
      const queue = unsentRef.current;
      try {
        while (queue.length > 0) {
          try {
            await recordReading(queue[0]);
            queue.shift();
            saved();
          } catch (err) {
            // 記録できなくても、読むのを邪魔してはならない。残して、次の機会にまた送る
            console.error("Failed to save the reading log:", err);
            failed(err);
            while (queue.length > MAX_UNSENT) queue.shift();
            return;
          }
        }
      } finally {
        busyRef.current = false;
      }
    })();
  }, [failed, saved]);

  /** 貯めている分を送り分にして、送る */
  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const s = sessionRef.current;
    if (s && hasPending(s) && s.book.fingerprint) {
      const restarted = s.tracker.restarted !== s.sentRestarted ? s.tracker.restarted : undefined;
      const delta: ReadingLogDelta = {
        fingerprint: s.book.fingerprint,
        identifier: s.book.identifier,
        title: s.book.title,
        author: s.book.author,
        day: s.day ?? localDay(new Date()),
        seconds: s.seconds,
        chars: s.chars,
        finishes: s.finishes,
        ...(restarted === undefined ? {} : { restarted }),
      };
      s.sentRestarted = s.tracker.restarted;
      s.seconds = 0;
      s.chars = 0;
      s.finishes = [];
      s.day = null;
      unsentRef.current.push(delta);
    }
    if (unsentRef.current.length > 0) send();
  }, [send]);

  const scheduleFlush = useCallback(() => {
    if (timerRef.current !== null) return;
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      flush();
    }, FLUSH_AFTER_MS);
  }, [flush]);

  /** 貯める分の日付を今の日付にする。日をまたいでいたら、前の日の分を先に送り分にする */
  const dayNow = useCallback(
    (s: Session): string => {
      const day = localDay(new Date());
      if (s.day !== null && s.day !== day) flush();
      s.day = day;
      return day;
    },
    [flush]
  );

  const credit = useCallback(
    (s: Session, ms: number) => {
      if (ms <= 0) return;
      dayNow(s);
      s.carryMs += ms;
      const whole = Math.floor(s.carryMs / 1000);
      s.carryMs -= whole * 1000;
      s.seconds += whole;
      if (hasPending(s)) scheduleFlush();
    },
    [dayNow, scheduleFlush]
  );

  /** 窓が後ろへ回った・隠れた・閉じる。そこまでを数えて止め、書く */
  const stop = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    const result = pause(s.clock, Date.now());
    s.clock = result.clock;
    credit(s, result.ms);
    flush();
  }, [credit, flush]);

  const start = useCallback(() => {
    const s = sessionRef.current;
    if (s) s.clock = resume(Date.now());
  }, []);

  /** 本を追い始める。`status` は、その本の記録の状態 (src/api.ts の openBookRecords が読んだもの) */
  const openBook = useCallback(
    (book: OpenedBook, status: { finishes: number; restarted: boolean; lastFinishDay?: string | null } | null | undefined) => {
      stop();
      const tracker = startTracking(status);
      sessionRef.current = {
        book,
        tracker,
        clock: STOPPED,
        carryMs: 0,
        day: null,
        seconds: 0,
        chars: 0,
        finishes: [],
        sentRestarted: tracker.restarted,
      };
      if (document.visibilityState === "visible" && document.hasFocus()) start();
    },
    [stop, start]
  );

  /** 追うのをやめ、貯めた分を書く */
  const closeBook = useCallback(() => {
    stop();
    sessionRef.current = null;
  }, [stop]);

  /** 画面が今測った位置。読み終えた回の数え方は ../reader/readingLog.ts */
  const observe = useCallback(
    (progress: number, finished: boolean) => {
      const s = sessionRef.current;
      if (!s) return;
      const now = new Date();
      const day = localDay(now);
      const result = observePosition(s.tracker, progress, finished, day);
      s.tracker = result.tracker;
      if (result.counted) {
        dayNow(s);
        s.finishes.push({ at: now.toISOString(), day });
        // 読み終えたことは、貯めずにすぐ書く
        flush();
      } else if (hasPending(s)) {
        scheduleFlush();
      }
    },
    [dayNow, flush, scheduleFlush]
  );

  /** 先のページへめくった。読んだと言えるページの字数 (./useReadingPace.ts) */
  const pageRead = useCallback(
    (chars: number) => {
      const s = sessionRef.current;
      if (!s || !(chars > 0)) return;
      dayNow(s);
      s.chars += Math.floor(chars);
      scheduleFlush();
    },
    [dayNow, scheduleFlush]
  );

  /** 貯めている分を書き、書き込みが終わるのを待つ。ウィンドウを閉じる前に呼ぶ */
  const settle = useCallback(async () => {
    stop();
    flush();
    await sendingRef.current;
  }, [stop, flush]);

  useEffect(() => {
    // 操作。窓の外 (ブラウザの iframe の中) の操作は、ページ送りの領域が窓で受ける
    const onOperate = () => {
      const s = sessionRef.current;
      if (!s) return;
      const result = operate(s.clock, Date.now());
      s.clock = result.clock;
      credit(s, result.ms);
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") stop();
      else if (document.hasFocus()) start();
    };
    const options = { capture: true, passive: true } as const;
    const events = ["keydown", "mousedown", "wheel", "touchstart"] as const;
    for (const name of events) window.addEventListener(name, onOperate, options);
    window.addEventListener("blur", stop);
    window.addEventListener("focus", start);
    window.addEventListener("pagehide", stop);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      for (const name of events) window.removeEventListener(name, onOperate, options);
      window.removeEventListener("blur", stop);
      window.removeEventListener("focus", start);
      window.removeEventListener("pagehide", stop);
      document.removeEventListener("visibilitychange", onHidden);
      stop();
    };
  }, [credit, stop, start]);

  return { openBook, closeBook, observe, pageRead, settle };
}
