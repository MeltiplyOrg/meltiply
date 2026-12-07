import { createContext } from "react";

export type TranslateMessage = (message: string) => string;

export const TranslationContext = createContext<TranslateMessage>((message) => message);
