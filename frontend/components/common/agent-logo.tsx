import { agentLogo } from "@/lib/agent-logos";
import { cn } from "@/lib/utils";

/**
 * Small mark for a recognised Agent CLI, in its brand colour when it has one.
 * Renders nothing for an unknown or missing key, so callers can pass whatever
 * the Router sent.
 */
export function AgentLogo({ agentKey, className }: { agentKey: unknown; className?: string }) {
  const logo = agentLogo(agentKey);
  if (!logo) return null;
  return (
    <span
      role="img"
      aria-label={logo.label}
      title={logo.label}
      className={cn("inline-flex h-3 w-3 shrink-0 items-center justify-center text-slate-500 [&>svg]:h-full [&>svg]:w-full", className)}
      style={logo.color ? { color: logo.color } : undefined}
      // Only frozen local assets from lib/agent-logos, never Server markup.
      dangerouslySetInnerHTML={{ __html: logo.svg }}
    />
  );
}
