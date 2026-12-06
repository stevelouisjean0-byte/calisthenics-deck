import { session } from '../../lib/gate.js';
export const onRequest = context => session(context);
