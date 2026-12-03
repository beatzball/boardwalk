import { describe, expect, it } from 'vitest';
import { WheelGesture } from '../graph/camera.js';

describe('map wheel gestures', () => {
  it('keeps an accelerating scroll in pan mode until the wheel goes quiet', () => {
    const gesture = new WheelGesture();
    const wheel = (deltaY: number, timeStamp: number) =>
      gesture.modeFor({ deltaY, timeStamp, deltaX: 0, deltaMode: 0, ctrlKey: false });

    expect(wheel(35, 100)).toBe('pan');
    expect(wheel(50, 190)).toBe('pan');
    expect(wheel(75, 275)).toBe('pan');
    expect(wheel(120, 426)).toBe('zoom');
    expect(wheel(30, 440)).toBe('zoom');
  });

  it('treats Ctrl-wheel as zoom during a pan and recognizes line-mode mouse steps', () => {
    const gesture = new WheelGesture();
    const smallStep = { deltaX: 0, deltaY: 12, deltaMode: 0, ctrlKey: false, timeStamp: 100 };

    expect(gesture.modeFor(smallStep)).toBe('pan');
    expect(gesture.modeFor({ ...smallStep, timeStamp: 110, ctrlKey: true })).toBe('zoom');
    expect(gesture.modeFor({ ...smallStep, timeStamp: 120 })).toBe('pan');
    expect(gesture.modeFor({ ...smallStep, timeStamp: 280, deltaMode: 1, deltaY: 1 })).toBe('zoom');
  });
});
