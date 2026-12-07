import { z } from 'zod';

/** Response schema for 204 No Content. */
export const noContent = z.null().describe('Pas de contenu');
