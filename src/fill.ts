/**
 * A button that fills up like a progress bar while its work runs. The fill is a `transform` on the
 * button's ::before (see styles.css), which the browser animates off the main thread, so it keeps
 * moving through synchronous work such as inking the map or rendering a PNG: before such a step,
 * aim the fill at where the step ends and give it the step's expected duration.
 */
export type ButtonFill = {
  /** Show the fill, empty. */
  start(): void;
  /** Move towards `fraction` (0–1) over `ms`, slowing as it nears it unless `linear`. */
  to(fraction: number, ms: number, linear?: boolean): void;
  /** Fill to the end, then clear the fill. */
  finish(): void;
  /** Hide the fill straight away. */
  cancel(): void;
};

const EASE_OUT = 'cubic-bezier(0.2, 0.6, 0.35, 1)';

export function buttonFill(button: HTMLButtonElement): ButtonFill {
  let clearTimer: ReturnType<typeof setTimeout> | undefined;

  const set = (fraction: number, ms: number, easing: string) => {
    button.style.setProperty('--fill', String(Math.min(1, Math.max(0, fraction))));
    button.style.setProperty('--fill-ms', `${Math.round(ms)}ms`);
    button.style.setProperty('--fill-ease', easing);
  };

  const cancel = () => {
    clearTimeout(clearTimer);
    button.classList.remove('filling');
    set(0, 0, 'linear');
  };

  return {
    start() {
      cancel();
      // Commit the empty fill now, so the next `to` animates from zero rather than from wherever
      // a previous fill was still finishing.
      void getComputedStyle(button, '::before').transform;
      button.classList.add('filling');
    },
    to(fraction, ms, linear = false) {
      set(fraction, ms, linear ? 'linear' : EASE_OUT);
    },
    finish() {
      set(1, 150, 'ease-out');
      clearTimeout(clearTimer);
      clearTimer = setTimeout(cancel, 450);
    },
    cancel,
  };
}

/**
 * How long a kind of synchronous work will take, from its size in some unit (features, characters)
 * and the time per unit the last run took; a cautious first guess until there is a last run.
 * `fillMs` stretches the estimate to twice its length for the fill, so an ease-out fill is about
 * 85% full when the estimate runs out and keeps creeping, rather than sitting full while work goes on.
 */
export function workEstimate(firstGuessMs: number) {
  let msPerUnit: number | null = null;
  return {
    fillMs(units: number): number {
      return 2 * (msPerUnit === null ? firstGuessMs : msPerUnit * units);
    },
    record(ms: number, units: number): void {
      msPerUnit = ms / Math.max(1, units);
    },
  };
}
