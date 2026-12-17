import { Toast } from './Toast';
import type { ToastQueue } from './toastQueue';

/** The single {@link Toast} of a screen, showing the head of `toasts`. */
export function ToastHost({ toasts }: { toasts: ToastQueue }) {
  const { current, hide } = toasts;
  return (
    <Toast
      message={current?.text ?? null}
      {...(current === null ? {} : { messageId: current.id })}
      {...(current?.durationMs === undefined ? {} : { durationMs: current.durationMs })}
      {...(current?.action === undefined ? {} : { action: current.action })}
      onHide={hide}
    />
  );
}
