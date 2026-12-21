// Copyright 2024 VoteChain Contributors
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * CreateProposal page — issue #326
 *
 * Renders the proposal creation form and handles post-submit navigation.
 * On success the user is redirected to the proposal detail page for the
 * newly created proposal.  On cancel they are sent back to the proposals list.
 */

import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CreateProposalForm } from '../components/CreateProposalForm';

/**
 * Parameter fields that may be carried over when cloning a proposal.
 * State fields (votes, timestamps, status/state) are intentionally excluded.
 */
export interface ProposalDraft {
  title: string;
  description: string;
  quorum: number;
  duration: number;
}

interface SourceProposal {
  id: string;
  title?: string;
  description?: string;
  quorum?: number;
  duration?: number;
}

/** Derive an editable draft containing only parameter fields from a source proposal. */
export function deriveDraftFromProposal(source: SourceProposal): ProposalDraft {
  return {
    title: source.title ?? '',
    description: source.description ?? '',
    quorum: typeof source.quorum === 'number' ? source.quorum : 0,
    duration: typeof source.duration === 'number' ? source.duration : 0,
  };
}

export default function CreateProposal() {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const [successId, setSuccessId] = useState<string | null>(null);
  const [initialDraft, setInitialDraft] = useState<ProposalDraft | undefined>(undefined);
  const [cloneError, setCloneError] = useState<string | null>(null);

  const cloneFrom = searchParams.get('cloneFrom');

  useEffect(() => {
    if (!cloneFrom) {
      setInitialDraft(undefined);
      setCloneError(null);
      return;
    }

    let cancelled = false;

    async function loadSource() {
      try {
        const response = await fetch(`/api/proposals/${encodeURIComponent(cloneFrom as string)}`);
        if (!response.ok) {
          throw new Error(`Failed to load proposal ${cloneFrom}`);
        }
        const source = (await response.json()) as SourceProposal;
        if (!cancelled) {
          setInitialDraft(deriveDraftFromProposal(source));
          setCloneError(null);
        }
      } catch {
        if (!cancelled) {
          setInitialDraft(undefined);
          setCloneError(t('createProposal.cloneError'));
        }
      }
    }

    loadSource();
    return () => {
      cancelled = true;
    };
  }, [cloneFrom, t]);

  function handleSuccess(proposalId: string) {
    setSuccessId(proposalId);
    // Navigate to the proposal detail page if we got an id; otherwise list.
    if (proposalId) {
      navigate(`/proposals/${proposalId}`);
    } else {
      navigate('/');
    }
  }

  function handleCancel() {
    navigate('/');
  }

  // Render a brief success banner while redirect fires (avoids blank flash).
  if (successId) {
    return (
      <main style={pageStyles.main} aria-live="polite">
        <p style={pageStyles.successMsg}>
          {t('createProposal.successMessage', { id: successId })}
        </p>
      </main>
    );
  }

  return (
    <main style={pageStyles.main}>
      {cloneError && (
        <p style={pageStyles.errorMsg} role="alert">
          {cloneError}
        </p>
      )}
      <CreateProposalForm
        onSuccess={handleSuccess}
        onCancel={handleCancel}
        initialDraft={initialDraft}
      />
    </main>
  );
}

const pageStyles: Record<string, React.CSSProperties> = {
  main: {
    padding: '32px 16px',
    background: '#121212',
    minHeight: '100vh',
  },
  successMsg: {
    color: '#66bb6a',
    fontSize: 16,
    textAlign: 'center',
    marginTop: 48,
  },
  errorMsg: {
    color: '#ef5350',
    fontSize: 14,
    textAlign: 'center',
    marginBottom: 16,
  },
};
