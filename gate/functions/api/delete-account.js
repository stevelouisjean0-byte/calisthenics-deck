import { deleteAccount } from '../../lib/gate.js';
export const onRequest = context => deleteAccount(context);
