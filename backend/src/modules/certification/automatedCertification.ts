import type { Certification } from './certification.service';
import type { CertificationAutomation } from './certificationAutomation';

/**
 * What it takes to certify in the automated way, the one every front door offers (the dashboard,
 * the embeddable component and `/v1`): the password of the Organization's DGII portal account, then
 * running the process. Giving the password or running it is itself the Organization starting its
 * certification, so neither asks it to start first: starting again changes nothing.
 */
export function createAutomatedCertification({
  certification,
  automation,
}: {
  certification: Pick<Certification, 'start'>;
  automation: Pick<CertificationAutomation, 'savePortalPassword' | 'start' | 'pause'>;
}) {
  return {
    async savePassword(password: string): Promise<void> {
      await certification.start('automated');
      await automation.savePortalPassword(password);
    },

    /** Starts the certification, or continues it after a pause or an error. `actor` is who asked. */
    async run(actor: string): Promise<void> {
      await certification.start('automated');
      await automation.start(actor);
    },

    pause: () => automation.pause(),
  };
}

export type AutomatedCertification = ReturnType<typeof createAutomatedCertification>;
