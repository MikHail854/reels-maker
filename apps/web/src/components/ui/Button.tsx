import type { ComponentPropsWithRef } from 'react';

import { type ButtonSize, buttonClass, type ButtonVariant } from './styles';

export type ButtonProps = ComponentPropsWithRef<'button'> & {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
};

/** Text button of the design system (prd 3.22.1). `type` defaults to `"button"`. */
export function Button({
  variant = 'secondary',
  size = 'md',
  type = 'button',
  className,
  ...rest
}: ButtonProps) {
  const extra = className === undefined ? '' : ` ${className}`;
  return <button type={type} className={`${buttonClass(variant, size)}${extra}`} {...rest} />;
}
