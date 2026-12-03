"use client";
import * as React from "react";
import { Input } from "@heroui/react";

export function PasswordField({
  label,
  value,
  onChange,
  autoComplete = "new-password",
  autoFocus = false,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: "new-password" | "current-password";
  autoFocus?: boolean;
  disabled?: boolean;
}) {
  const id = React.useId();
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        name={autoComplete}
        aria-label={label}
        className="w-full min-w-0"
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
        maxLength={256}
      />
    </div>
  );
}
