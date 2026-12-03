import { describe, expect, it } from 'vitest';
import {
  CERTIFICATION_STAGES,
  certificationProcessOf,
  PORTAL_STEP_COUNT,
  stageOfPortalStep,
  type AutomationProgress,
} from './certification';

const progress = (changes: Partial<AutomationProgress>): AutomationProgress => ({
  phase: 'idle',
  ...changes,
});

describe('stageOfPortalStep', () => {
  it('places every step of the portal in exactly one stage', () => {
    for (let step = 1; step <= PORTAL_STEP_COUNT; step += 1) {
      const stage = stageOfPortalStep(step);
      expect(stage, `step ${step}`).toBeDefined();
      expect(CERTIFICATION_STAGES).toContain(stage);
    }
    expect(stageOfPortalStep(PORTAL_STEP_COUNT + 1)).toBeUndefined();
  });

  it('follows the portal’s progress bar', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 11, 12, 15].map(stageOfPortalStep)).toEqual([
      'application',
      'data_tests',
      'approval_tests',
      'simulation',
      'printed',
      'printed',
      'communication',
      'communication',
      'production',
      'production',
    ]);
  });
});

describe('certificationProcessOf', () => {
  it('is certified in production, whatever the records say', () => {
    expect(certificationProcessOf('ecf', true, progress({ phase: 'blocked' }))).toEqual({
      status: 'certified',
    });
  });

  it('has not started before the certification does', () => {
    expect(certificationProcessOf('testecf', false, progress({}))).toEqual({
      status: 'not_started',
    });
  });

  it.each([
    ['idle', 'needs_action'],
    ['needs_password', 'needs_action'],
    ['blocked', 'needs_action'],
    ['running', 'in_progress'],
    ['waiting', 'in_progress'],
    ['complete', 'complete'],
  ] as const)('is %s → %s', (phase, status) => {
    expect(certificationProcessOf('certecf', true, progress({ phase })).status).toBe(status);
  });

  it('says the stage of the portal’s step, and the requirements before the portal is reached', () => {
    expect(certificationProcessOf('certecf', true, progress({ phase: 'running' })).stage).toBe(
      'requirements',
    );
    expect(
      certificationProcessOf('certecf', true, progress({ phase: 'running', portalStep: 7 })).stage,
    ).toBe('communication');
  });

  it('carries DGII’s words and what to do about them, never the portal’s step number', () => {
    const process = certificationProcessOf(
      'certecf',
      true,
      progress({
        phase: 'blocked',
        portalStep: 1,
        activity: 'application_rejected',
        message: 'El representante no corresponde.',
        hint: 'representative',
        updatedAt: '2026-10-30T12:00:00.000Z',
      }),
    );

    expect(process).toEqual({
      status: 'needs_action',
      phase: 'blocked',
      stage: 'application',
      activity: 'application_rejected',
      message: 'El representante no corresponde.',
      hint: 'representative',
      updatedAt: '2026-10-30T12:00:00.000Z',
    });
    expect(process).not.toHaveProperty('portalStep');
  });
});
