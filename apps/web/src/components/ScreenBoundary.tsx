import { Component, type ErrorInfo, type ReactNode } from 'react';

type ScreenBoundaryProps = {
  /** Receives the render failure (the app turns it into the §4 `E_INTERNAL` banner). */
  readonly onError: (error: unknown) => void;
  readonly children: ReactNode;
};

type ScreenBoundaryState = { readonly failed: boolean };

/**
 * Error boundary around the current screen (reels-conventions §3, prd §4): a failure while
 * rendering — e.g. a lazy screen chunk that 404s after a redeploy — is reported instead of
 * unmounting the root (blank page, finished run lost). Renders nothing once failed; the app shows
 * the blocking banner, and a new boundary (keyed by screen) is mounted after «Начать заново».
 */
export class ScreenBoundary extends Component<ScreenBoundaryProps, ScreenBoundaryState> {
  override state: ScreenBoundaryState = { failed: false };

  static getDerivedStateFromError(): ScreenBoundaryState {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, _info: ErrorInfo): void {
    this.props.onError(error);
  }

  override render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
