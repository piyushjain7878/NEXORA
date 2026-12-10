// HARNESS SELF-CHECK — not a QA scenario.
//
// This file only proves that the QA runner works end to end: the in-memory database starts, the
// application boots through qa/support, and HTTP requests round-trip. Its expectations come from
// the published API conventions (docs/api/conventions.md: response envelope and health
// endpoints), not from implementation code. Written by Code0 in Batch 0; it is not counted as
// independent QA evidence. Real scenarios live in qa/specs and are authored by the QA owner.
import { API, startQaApp } from '../support/http.js';

let qa;

beforeAll(async () => {
  qa = await startQaApp({ label: 'harness' });
});

afterAll(async () => {
  await qa?.stop();
});

describe('QA harness self-check', () => {
  it('reaches the running application over HTTP (liveness)', async () => {
    const res = await qa.client().get(`${API}/health`);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('ok');
  });

  it('has a working database behind the application (readiness)', async () => {
    const res = await qa.client().get(`${API}/health/ready`);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ status: 'ready', checks: { database: 'up' } });
  });
});
