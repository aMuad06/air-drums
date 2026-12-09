// DOM controls: control bar, settings panel, onboarding, notices, shortcuts.
import {
  createElement,
  Circle,
  Drum,
  Metronome,
  Minus,
  Play,
  Plus,
  Settings2,
  Sparkles,
  Square,
  Trash2,
  X,
  type IconNode,
} from 'lucide';
import { KITS } from './audio';
import type { LooperState } from './looper';
import { BPM_MAX, BPM_MIN, clamp, type Settings } from './settings';

const ICONS: Record<string, IconNode> = {
  circle: Circle,
  drum: Drum,
  metronome: Metronome,
  minus: Minus,
  play: Play,
  pocket: Sparkles,
  plus: Plus,
  settings: Settings2,
  square: Square,
  trash: Trash2,
  x: X,
};

export interface UIHandlers {
  start(): void;
  keyboardOnly(): void;
  pad(index: number): void;
  record(): void;
  play(): void;
  clear(): void;
  metronome(): void;
  pocket(): void;
  nextKit(): void;
  toggleDebug(): void;
  change(patch: Partial<Settings>): void;
}

export interface NoticeAction {
  label: string;
  run(): void;
}

export interface Notice {
  title: string;
  body: string;
  primary: NoticeAction;
  secondary?: NoticeAction;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function icon(name: string): SVGElement {
  const svg = createElement(ICONS[name], { 'aria-hidden': 'true', focusable: 'false' });
  svg.dataset.iconName = name;
  return svg;
}

function setIcon(el: HTMLElement, name: string) {
  el.querySelector('svg[data-icon-name]')?.replaceWith(icon(name));
}

/** Updates a button's accessible name and its tooltip text together. */
function setLabel(el: HTMLElement, label: string, tip = label) {
  el.setAttribute('aria-label', label);
  const t = el.querySelector('.tip-label');
  if (t) t.textContent = tip;
}

export class UI {
  readonly app = $('app');
  private bar = $('bar');
  private panel = $('settings');
  private btnSettings = $<HTMLButtonElement>('btn-settings');
  private btnRecord = $<HTMLButtonElement>('btn-record');
  private btnPlay = $<HTMLButtonElement>('btn-play');
  private btnClear = $<HTMLButtonElement>('btn-clear');
  private btnMetronome = $<HTMLButtonElement>('btn-metronome');
  private btnKit = $<HTMLButtonElement>('btn-kit');
  private btnPocket = $<HTMLButtonElement>('btn-pocket');
  private loopText = $('loop-status-text');
  private hint = $('hint');
  private hintText = $('hint-text');
  private hintAction = $<HTMLButtonElement>('hint-action');
  private progress = $('progress');
  private progressBar = $('progress-bar');
  private notice = $('notice');
  private coach = $('coach');
  private debug = $('debug');
  private sensitivity = $<HTMLInputElement>('sensitivity');
  private lastFocus: HTMLElement | null = null;
  private playIcon = 'play';
  private coachTimer = 0;
  onCoachDismiss: () => void = () => {};

  constructor(private h: UIHandlers) {
    this.hydrate();
    this.bind();
  }

  // ---------- Setup ----------

  private hydrate() {
    document.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
      el.prepend(icon(el.dataset.icon!));
    });
    document.querySelectorAll<HTMLElement>('[data-tip]').forEach((el) => {
      const tip = document.createElement('span');
      tip.className = 'tip';
      tip.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'tip-label';
      label.textContent = el.dataset.tip!;
      tip.append(label);
      if (el.dataset.kbd) {
        const k = document.createElement('kbd');
        k.textContent = el.dataset.kbd;
        tip.append(k);
      }
      el.append(tip);
    });
  }

  private bind() {
    $('btn-start').addEventListener('click', () => this.h.start());
    $('btn-keys').addEventListener('click', () => this.h.keyboardOnly());
    this.btnRecord.addEventListener('click', () => this.h.record());
    this.btnPlay.addEventListener('click', () => this.h.play());
    this.btnClear.addEventListener('click', () => this.h.clear());
    this.btnMetronome.addEventListener('click', () => this.h.metronome());
    this.btnKit.addEventListener('click', () => this.h.nextKit());
    this.btnPocket.addEventListener('click', () => this.h.pocket());
    this.btnSettings.addEventListener('click', () => this.toggleSettings());
    $('btn-close-settings').addEventListener('click', () => this.toggleSettings(false));
    $('coach-dismiss').addEventListener('click', () => this.hideCoach());

    // Segmented controls (kit, loop length) behave as radio groups.
    document.querySelectorAll<HTMLElement>('.segmented[data-setting]').forEach((group) => {
      const key = group.dataset.setting as 'kit' | 'bars' | 'strike';
      const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
      const pick = (btn: HTMLButtonElement) => {
        const v = btn.dataset.value!;
        if (key === 'bars') this.h.change({ bars: Number(v) as 1 | 2 | 4 });
        else if (key === 'kit') this.h.change({ kit: v as Settings['kit'] });
        else this.h.change({ strike: v as Settings['strike'] });
      };
      radios.forEach((btn) => btn.addEventListener('click', () => pick(btn)));
      group.addEventListener('keydown', (e) => {
        const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!dir) return;
        e.preventDefault();
        const i = radios.findIndex((r) => r.getAttribute('aria-checked') === 'true');
        const next = radios[(i + dir + radios.length) % radios.length];
        if (next.disabled) return;
        pick(next);
        next.focus();
      });
    });

    // Switches
    document.querySelectorAll<HTMLButtonElement>('.switch[data-setting]').forEach((sw) => {
      sw.addEventListener('click', () => {
        const key = sw.dataset.setting as 'showVideo' | 'showSkeleton' | 'mirror' | 'pocket';
        this.h.change({ [key]: sw.getAttribute('aria-checked') !== 'true' });
      });
    });

    // Sensitivity
    this.sensitivity.addEventListener('input', () => this.h.change({ sensitivity: Number(this.sensitivity.value) }));

    // BPM steppers (one in the bar, one in the panel)
    document.querySelectorAll<HTMLElement>('.stepper[data-setting="bpm"]').forEach((stepper) => {
      const input = stepper.querySelector<HTMLInputElement>('.bpm-input')!;
      stepper.querySelectorAll<HTMLButtonElement>('[data-step]').forEach((b) => {
        b.addEventListener('click', (e) => {
          const step = Number(b.dataset.step) * (e.shiftKey ? 5 : 1);
          this.h.change({ bpm: clamp(Number(input.value) + step, BPM_MIN, BPM_MAX) });
        });
      });
      const commit = () => {
        const n = parseInt(input.value, 10);
        this.h.change({ bpm: Number.isNaN(n) ? Number(input.defaultValue) : clamp(n, BPM_MIN, BPM_MAX) });
      };
      input.addEventListener('change', commit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          commit();
          input.blur();
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const step = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 5 : 1);
          this.h.change({ bpm: clamp(Number(input.value) + step, BPM_MIN, BPM_MAX) });
        } else if (e.key === 'Escape') {
          input.value = input.defaultValue;
          input.blur();
        }
      });
      input.addEventListener('focus', () => input.select());
    });

    window.addEventListener('keydown', (e) => this.onKey(e));
  }

  private onKey(e: KeyboardEvent) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target instanceof HTMLInputElement && target.type === 'text') return;

    if (e.key === 'Escape') {
      if (this.panel.classList.contains('is-open')) this.toggleSettings(false);
      else if (!this.coach.hidden) this.hideCoach();
      return;
    }
    if (this.app.dataset.screen !== 'play' || !this.notice.hidden) return;

    const digit = /^(?:Digit|Numpad)([0-9])$/.exec(e.code);
    if (digit) {
      e.preventDefault();
      // 1..9 then 0, like the number row.
      if (!e.repeat) this.h.pad((Number(digit[1]) + 9) % 10);
      return;
    }
    if (e.repeat) return;
    switch (e.code) {
      case 'KeyR':
        this.h.record();
        break;
      case 'Space':
        e.preventDefault(); // don't also activate the focused button
        this.h.play();
        break;
      case 'KeyM':
        this.h.metronome();
        break;
      case 'KeyK':
        this.h.nextKit();
        break;
      case 'KeyP':
        this.h.pocket();
        break;
      case 'KeyS':
        this.toggleSettings();
        break;
      case 'KeyD':
        this.h.toggleDebug();
        break;
      default:
        return;
    }
  }

  // ---------- Screens ----------

  showPlay() {
    this.app.dataset.screen = 'play';
    this.bar.hidden = false;
    $('start').setAttribute('aria-hidden', 'true');
    $('start').inert = true;
  }

  setStartBusy(busy: boolean) {
    const start = $('start');
    start.setAttribute('aria-busy', String(busy));
    $<HTMLButtonElement>('btn-start').textContent = busy ? 'Starting…' : 'Start';
  }

  /** Replaces the start screen copy when the camera can't be used at all. */
  showUnsupportedStart(body: string) {
    $('start-lede').textContent = body;
    $('btn-start').hidden = true;
    const keys = $<HTMLButtonElement>('btn-keys');
    keys.className = 'btn btn--primary btn--lg';
  }

  setCamera(on: boolean) {
    this.app.dataset.camera = on ? 'on' : 'off';
  }

  // ---------- Notices ----------

  showNotice(n: Notice) {
    this.lastFocus = document.activeElement as HTMLElement | null;
    $('notice-title').textContent = n.title;
    $('notice-body').textContent = n.body;
    const primary = $<HTMLButtonElement>('notice-primary');
    const secondary = $<HTMLButtonElement>('notice-secondary');
    primary.textContent = n.primary.label;
    primary.onclick = () => {
      this.hideNotice();
      n.primary.run();
    };
    secondary.hidden = !n.secondary;
    if (n.secondary) {
      secondary.textContent = n.secondary.label;
      secondary.onclick = () => {
        this.hideNotice();
        n.secondary!.run();
      };
    }
    this.notice.hidden = false;
    primary.focus();
  }

  hideNotice() {
    this.notice.hidden = true;
    this.lastFocus?.focus?.();
  }

  // ---------- Progress, hint, coach ----------

  setProgress(p: number | null) {
    if (p === null) {
      this.progress.hidden = true;
      return;
    }
    this.progress.hidden = false;
    this.progress.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    this.progressBar.style.transform = `scaleX(${p})`;
  }

  setHint(text: string | null, action?: NoticeAction) {
    if (!text) {
      this.hint.hidden = true;
      return;
    }
    if (this.hintText.textContent !== text) this.hintText.textContent = text;
    this.hint.hidden = false;
    this.hintAction.hidden = !action;
    if (action) {
      this.hintAction.textContent = action.label;
      this.hintAction.onclick = action.run;
    }
  }

  showCoach() {
    this.coach.hidden = false;
    // It is a hint, not a blocker: fade on its own after a while.
    this.coachTimer = window.setTimeout(() => this.hideCoach(), 12000);
  }

  hideCoach() {
    if (this.coach.hidden) return;
    clearTimeout(this.coachTimer);
    const hadFocus = this.coach.contains(document.activeElement);
    this.coach.hidden = true;
    if (hadFocus) this.btnSettings.focus();
    this.onCoachDismiss();
  }

  get coachVisible() {
    return !this.coach.hidden;
  }

  // ---------- Settings panel ----------

  toggleSettings(open = !this.panel.classList.contains('is-open')) {
    this.panel.classList.toggle('is-open', open);
    this.panel.inert = !open;
    this.panel.setAttribute('aria-hidden', String(!open));
    this.btnSettings.setAttribute('aria-expanded', String(open));
    this.btnSettings.setAttribute('aria-pressed', String(open));
    if (open) {
      this.lastFocus = document.activeElement as HTMLElement | null;
      $('btn-close-settings').focus({ preventScroll: true });
    } else if (this.panel.contains(document.activeElement) || document.activeElement === document.body) {
      (this.lastFocus && document.contains(this.lastFocus) ? this.lastFocus : this.btnSettings).focus({ preventScroll: true });
    }
  }

  /** Reflects settings in every control. Cheap; call after any change. */
  syncSettings(s: Settings) {
    this.app.dataset.video = s.showVideo ? 'on' : 'off';
    this.app.dataset.mirror = s.mirror ? 'on' : 'off';

    document.querySelectorAll<HTMLButtonElement>('.switch[data-setting]').forEach((sw) => {
      const key = sw.dataset.setting as 'showVideo' | 'showSkeleton' | 'mirror' | 'pocket';
      sw.setAttribute('aria-checked', String(s[key]));
    });
    document.querySelectorAll<HTMLElement>('.segmented[data-setting]').forEach((group) => {
      const value = String(s[group.dataset.setting as 'kit' | 'bars' | 'strike']);
      group.querySelectorAll<HTMLButtonElement>('[role="radio"]').forEach((r) => {
        const on = r.dataset.value === value;
        r.setAttribute('aria-checked', String(on));
        r.tabIndex = on ? 0 : -1;
      });
    });
    document.querySelectorAll<HTMLInputElement>('.bpm-input').forEach((input) => {
      input.defaultValue = String(s.bpm);
      if (document.activeElement !== input) input.value = String(s.bpm);
    });

    this.sensitivity.value = String(s.sensitivity);
    this.sensitivity.style.setProperty('--fill', `${((s.sensitivity - 1) / 9) * 100}%`);
    $('sensitivity-value').textContent = String(s.sensitivity);

    const kit = KITS.find((k) => k.id === s.kit)!;
    $('kit-label').textContent = kit.label;
    setLabel(this.btnKit, `Kit: ${kit.label}. Switch kit`, 'Switch kit');

    this.btnPocket.setAttribute('aria-pressed', String(s.pocket));
    setLabel(this.btnPocket, s.pocket ? 'Pocket on. Turn off' : 'Pocket off. Turn on', s.pocket ? 'Pocket is on: tighter timing, fuller hits' : 'Pocket is off: raw playing');

    this.btnMetronome.setAttribute('aria-pressed', String(s.metronome));
    setLabel(this.btnMetronome, s.metronome ? 'Turn metronome off' : 'Turn metronome on', 'Metronome');
  }

  /** Reflects looper state in the transport controls. */
  syncLooper(state: LooperState, hasLoop: boolean, status: string) {
    this.app.dataset.loop = state;
    if (this.loopText.textContent !== status) this.loopText.textContent = status;

    const recording = state === 'recording';
    this.btnRecord.setAttribute('aria-pressed', String(recording));
    setLabel(
      this.btnRecord,
      recording ? 'Finish recording' : hasLoop ? 'Overdub a new layer' : 'Record loop',
      recording ? 'Finish take' : hasLoop ? 'Overdub' : 'Record',
    );

    const showStop = state === 'playing' || recording;
    const nextIcon = showStop ? 'square' : 'play';
    if (nextIcon !== this.playIcon) {
      setIcon(this.btnPlay, nextIcon);
      this.playIcon = nextIcon;
    }
    setLabel(this.btnPlay, showStop ? 'Stop loop' : 'Play loop');
    this.btnPlay.disabled = !hasLoop && !recording;
    this.btnClear.disabled = !hasLoop && !recording;

    const locked = hasLoop || recording;
    document.querySelectorAll<HTMLButtonElement>('.segmented[data-setting="bars"] [role="radio"]').forEach((r) => {
      r.disabled = locked;
    });
    $('bars-help').hidden = !locked;
  }

  // ---------- Debug ----------

  get debugVisible() {
    return !this.debug.hidden;
  }

  toggleDebug() {
    this.debug.hidden = !this.debug.hidden;
  }

  setDebug(text: string) {
    if (this.debug.textContent !== text) this.debug.textContent = text;
  }
}
