/** Membership plan code (as sent by the host / backend) -> displayed tier name. Codes stay unchanged on the wire. */
const PLAN_DISPLAY_NAMES: Record<string, string> = { FREE: 'Free', PLUS: 'Pro', PRO: 'Premium' };

export function planDisplayName(plan: string): string {
    const key = String(plan).toUpperCase();
    return PLAN_DISPLAY_NAMES[key] ?? String(plan);
}
