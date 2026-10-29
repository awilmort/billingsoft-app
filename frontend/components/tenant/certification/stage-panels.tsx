'use client';

import type { CertificationStage, CertificationState, ConfirmationKey } from '@billingsoft/shared';
import { Check, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  ConfirmStep,
  CopyValues,
  Note,
  Step,
  Steps,
} from '@/components/tenant/certification/wizard-parts';
import { ConsumerDownloads, SetPanel } from '@/components/tenant/certification/set-panel';
import { SignFileCard } from '@/components/tenant/certification/sign-file-card';
import { Button } from '@/components/ui/button';
import { documentFileUrl } from '@/lib/api';
import { CERTIFICATE_PATH, DOCUMENTS_PATH, RECEIVED_PATH } from '@/lib/tenant-routes';

/** The host of a URL, which is what DGII's forms ask for (they add the protocol and the path). */
const hostOf = (url: string) => new URL(url).host;

type Props = { state: CertificationState };

/** Whether the Organization confirmed `key`. */
function confirmedIn(state: CertificationState, key: ConfirmationKey): boolean {
  return state.stages.some(({ confirmations }) =>
    confirmations.some((confirmation) => confirmation.key === key && confirmation.done),
  );
}

function RequirementsPanel({ state }: Props) {
  const t = useTranslations('tenant.certification.panels.requirements');
  return (
    <Steps>
      <Step number={1} where="here" title={t('certificate.title')} done={state.certificateReady}>
        {state.certificateReady ? (
          <p>{t('certificate.ready')}</p>
        ) : (
          <>
            <p>{t('certificate.missing')}</p>
            <Button asChild className="self-start">
              <Link href={CERTIFICATE_PATH}>{t('certificate.action')}</Link>
            </Button>
          </>
        )}
      </Step>
      <Step number={2} where="portal" title={t('ofv.title')} done={confirmedIn(state, 'ofv_ready')}>
        <p>{t('ofv.intro')}</p>
        <ul className="list-disc space-y-1 pl-5">
          {(['rnc', 'access', 'ncf', 'representative', 'delegation'] as const).map((item) => (
            <li key={item}>{t(`ofv.items.${item}`)}</li>
          ))}
        </ul>
        <ConfirmStep
          confirmationKey="ofv_ready"
          done={confirmedIn(state, 'ofv_ready')}
          label={t('ofv.confirm')}
        />
      </Step>
    </Steps>
  );
}

function ApplicationPanel({ state }: Props) {
  const t = useTranslations('tenant.certification.panels.application');
  const { forms } = state;
  const values: [string, string][] = [
    [t('values.registration'), t('values.registrationValue')],
    [t('values.softwareType'), t('values.softwareTypeValue')],
    [t('values.softwareName'), forms.softwareName],
    [t('values.softwareVersion'), forms.softwareVersion],
    [t('values.receptionUrl'), hostOf(forms.receptionUrl)],
    [t('values.approvalUrl'), hostOf(forms.approvalUrl)],
    ...(forms.providerRnc
      ? ([[t('values.providerRnc'), forms.providerRnc]] as [string, string][])
      : []),
  ];
  return (
    <Steps>
      <Step number={1} where="portal" title={t('form.title')}>
        <p>{t('form.body')}</p>
        <CopyValues values={values} />
        <Note>{t('form.authenticationNote')}</Note>
      </Step>
      <Step number={2} where="portal" title={t('generate.title')}>
        <p>{t('generate.body')}</p>
      </Step>
      <Step number={3} where="here" title={t('sign.title')}>
        <p>{t('sign.body')}</p>
        <SignFileCard kind="application" />
      </Step>
      <Step number={4} where="portal" title={t('upload.title')}>
        <p>{t('upload.body')}</p>
      </Step>
      <Step
        number={5}
        where="portal"
        title={t('accepted.title')}
        done={confirmedIn(state, 'application_accepted')}
      >
        <p>{t('accepted.body')}</p>
        <ConfirmStep
          confirmationKey="application_accepted"
          done={confirmedIn(state, 'application_accepted')}
          label={t('accepted.confirm')}
        />
      </Step>
    </Steps>
  );
}

function DataTestsPanel({ state }: Props) {
  const t = useTranslations('tenant.certification.panels.dataTests');
  const complete = state.dataSet?.phase === 'complete';
  return (
    <Steps>
      <Step number={1} where="portal" title={t('download.title')}>
        <p>{t('download.body')}</p>
      </Step>
      <Step number={2} where="here" title={t('send.title')} done={complete}>
        <p>{t('send.body')}</p>
        <SetPanel set="data" progress={state.dataSet} />
      </Step>
      <Step
        number={3}
        where="portal"
        title={t('invoices.title')}
        done={confirmedIn(state, 'consumer_invoices_uploaded')}
      >
        <p>{t('invoices.body')}</p>
        <ConsumerDownloads progress={state.dataSet} />
        <ConfirmStep
          confirmationKey="consumer_invoices_uploaded"
          done={confirmedIn(state, 'consumer_invoices_uploaded')}
          label={t('invoices.confirm')}
        />
      </Step>
    </Steps>
  );
}

function ApprovalTestsPanel({ state }: Props) {
  const t = useTranslations('tenant.certification.panels.approvalTests');
  return (
    <Steps>
      <Step number={1} where="portal" title={t('download.title')}>
        <p>{t('download.body')}</p>
      </Step>
      <Step
        number={2}
        where="here"
        title={t('send.title')}
        done={state.approvalSet?.phase === 'complete'}
      >
        <p>{t('send.body')}</p>
        <SetPanel set="approvals" progress={state.approvalSet} />
      </Step>
    </Steps>
  );
}

function SimulationPanel({ state }: Props) {
  const t = useTranslations('tenant.certification.panels.simulation');
  const kinds = useTranslations('tenant.certification.kinds');
  return (
    <Steps>
      <Step number={1} where="here" title={t('issue.title')}>
        <p>{t('issue.body')}</p>
        <Button asChild className="self-start">
          <Link href={`${DOCUMENTS_PATH}/nuevo`}>{t('issue.action')}</Link>
        </Button>
        <Note>{t('issue.note')}</Note>
      </Step>
      <Step
        number={2}
        where="here"
        title={t('progress.title')}
        done={state.simulation.every(({ accepted, required }) => accepted >= required)}
      >
        <ul className="flex flex-col gap-2">
          {state.simulation.map(({ id, accepted, required }) => (
            <li key={id} className="flex flex-col gap-1 rounded-lg border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-foreground">{kinds(id)}</span>
                <span className="inline-flex items-center gap-1">
                  {accepted >= required && <Check className="size-4 text-success" aria-hidden />}
                  {t('count', { accepted, required })}
                </span>
              </div>
              <progress
                className="h-1.5 w-full"
                max={required}
                value={Math.min(accepted, required)}
                aria-label={t('countLabel', { kind: kinds(id), accepted, required })}
              />
            </li>
          ))}
        </ul>
      </Step>
    </Steps>
  );
}

function PrintedPanel({ state }: Props) {
  const t = useTranslations('tenant.certification.panels.printed');
  const kinds = useTranslations('tenant.certification.kinds');
  return (
    <Steps>
      <Step number={1} where="here" title={t('download.title')}>
        <p>{t('download.body')}</p>
        <ul className="flex flex-col gap-2">
          {state.simulation.map(({ id, documentId }) => (
            <li
              key={id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3"
            >
              <span className="text-foreground">{kinds(id)}</span>
              {documentId ? (
                <Button asChild variant="outline" size="sm">
                  <a href={documentFileUrl(documentId, 'pdf')} target="_blank" rel="noopener">
                    <ExternalLink aria-hidden />
                    {t('open')}
                  </a>
                </Button>
              ) : (
                <span>{t('missing')}</span>
              )}
            </li>
          ))}
        </ul>
      </Step>
      <Step
        number={2}
        where="portal"
        title={t('upload.title')}
        done={confirmedIn(state, 'printed_uploaded')}
      >
        <p>{t('upload.body')}</p>
        <ConfirmStep
          confirmationKey="printed_uploaded"
          done={confirmedIn(state, 'printed_uploaded')}
          label={t('upload.confirm')}
        />
      </Step>
      <Step
        number={3}
        where="portal"
        title={t('approved.title')}
        done={confirmedIn(state, 'printed_approved')}
      >
        <p>{t('approved.body')}</p>
        <ConfirmStep
          confirmationKey="printed_approved"
          done={confirmedIn(state, 'printed_approved')}
          label={t('approved.confirm')}
        />
      </Step>
    </Steps>
  );
}

function CommunicationPanel({ state }: Props) {
  const t = useTranslations('tenant.certification.panels.communication');
  const { forms } = state;
  return (
    <Steps>
      <Step
        number={1}
        where="portal"
        title={t('urls.title')}
        done={confirmedIn(state, 'test_urls_confirmed')}
      >
        <p>{t('urls.body')}</p>
        <CopyValues
          values={[
            [t('urls.reception'), hostOf(forms.receptionUrl)],
            [t('urls.approval'), hostOf(forms.approvalUrl)],
          ]}
        />
        <ConfirmStep
          confirmationKey="test_urls_confirmed"
          done={confirmedIn(state, 'test_urls_confirmed')}
          label={t('urls.confirm')}
        />
      </Step>
      <Step
        number={2}
        where="portal"
        title={t('reception.title')}
        done={confirmedIn(state, 'reception_test_passed')}
      >
        <p>{t('reception.body')}</p>
        <Button asChild variant="outline" className="self-start">
          <Link href={RECEIVED_PATH}>{t('reception.action')}</Link>
        </Button>
        <ConfirmStep
          confirmationKey="reception_test_passed"
          done={confirmedIn(state, 'reception_test_passed')}
          label={t('reception.confirm')}
        />
      </Step>
      <Step
        number={3}
        where="portal"
        title={t('approvals.title')}
        done={confirmedIn(state, 'approval_reception_passed')}
      >
        <p>{t('approvals.body')}</p>
        <ConfirmStep
          confirmationKey="approval_reception_passed"
          done={confirmedIn(state, 'approval_reception_passed')}
          label={t('approvals.confirm')}
        />
      </Step>
    </Steps>
  );
}

function ProductionPanel({ state }: Props) {
  const t = useTranslations('tenant.certification.panels.production');
  const { forms } = state;
  return (
    <Steps>
      <Step
        number={1}
        where="portal"
        title={t('urls.title')}
        done={confirmedIn(state, 'production_urls_confirmed')}
      >
        <p>{t('urls.body')}</p>
        <CopyValues
          values={[
            [t('urls.reception'), hostOf(forms.receptionUrl)],
            [t('urls.approval'), hostOf(forms.approvalUrl)],
          ]}
        />
        <ConfirmStep
          confirmationKey="production_urls_confirmed"
          done={confirmedIn(state, 'production_urls_confirmed')}
          label={t('urls.confirm')}
        />
      </Step>
      <Step
        number={2}
        where="here"
        title={t('declaration.title')}
        done={confirmedIn(state, 'declaration_submitted')}
      >
        <p>{t('declaration.body')}</p>
        <SignFileCard kind="declaration" />
        <ConfirmStep
          confirmationKey="declaration_submitted"
          done={confirmedIn(state, 'declaration_submitted')}
          label={t('declaration.confirm')}
        />
      </Step>
      <Step
        number={3}
        where="portal"
        title={t('finish.title')}
        done={confirmedIn(state, 'certification_finished')}
      >
        <p>{t('finish.body')}</p>
        <ConfirmStep
          confirmationKey="certification_finished"
          done={confirmedIn(state, 'certification_finished')}
          label={t('finish.confirm')}
        />
      </Step>
    </Steps>
  );
}

const PANELS: Record<CertificationStage, (props: Props) => React.ReactNode> = {
  requirements: RequirementsPanel,
  application: ApplicationPanel,
  data_tests: DataTestsPanel,
  approval_tests: ApprovalTestsPanel,
  simulation: SimulationPanel,
  printed: PrintedPanel,
  communication: CommunicationPanel,
  production: ProductionPanel,
};

/** The steps of one stage. */
export function StagePanel({
  stage,
  state,
}: {
  stage: CertificationStage;
  state: CertificationState;
}) {
  const Panel = PANELS[stage];
  return <Panel state={state} />;
}
