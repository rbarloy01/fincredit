import assert from 'node:assert/strict';
import test from 'node:test';
import { isAbortError } from '../src/db/index';

test('una lectura cancelada al salir de la pantalla se reconoce como cancelación, no como falla', () => {
  assert.equal(isAbortError({ message: 'AbortError: signal is aborted without reason' }), true);
  assert.equal(isAbortError({ name: 'AbortError', message: 'x' }), true);
  assert.equal(isAbortError({ message: 'permission denied for table loan_tapes' }), false);
  assert.equal(isAbortError(null), false);
});
