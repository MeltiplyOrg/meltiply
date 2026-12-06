type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export function parseJsonc(source: string, name?: string): JsonValue;
