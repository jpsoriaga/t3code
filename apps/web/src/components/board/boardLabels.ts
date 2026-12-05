export const BOARD_LABEL_COLOR_CLASSES = [
  "bg-info/12 text-info-foreground",
  "bg-success/12 text-success-foreground",
  "bg-warning/12 text-warning-foreground",
  "bg-destructive/12 text-destructive-foreground",
  "bg-primary/12 text-primary",
  "bg-secondary text-secondary-foreground",
  "bg-accent text-accent-foreground",
  "bg-muted text-muted-foreground",
] as const;

export function labelColorClass(label: string): string {
  const normalized = label.trim().toLowerCase();
  let hash = 2166136261;
  for (let index = 0; index < normalized.length; index += 1) {
    hash ^= normalized.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const bucket = (hash >>> 0) % BOARD_LABEL_COLOR_CLASSES.length;
  return BOARD_LABEL_COLOR_CLASSES[bucket] ?? BOARD_LABEL_COLOR_CLASSES[0];
}
