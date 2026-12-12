import { createContext } from "react";

/**
 * Whether what is shown is only to be watched: on a monitoring board a block
 * is looked at, not worked in. Its terminal takes no keys, its drawing is a
 * picture, its files are not changed, and it is started and ended elsewhere.
 */
export const Watching = createContext(false);
