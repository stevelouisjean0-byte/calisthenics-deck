import { gate } from '../lib/gate.js';
export const onRequest = context => gate(context);
