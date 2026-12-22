#!/usr/bin/env bash
# Copyright 2024 VoteChain Contributors
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# Setup script for CD pipeline deployment environment
#
# Secrets are NEVER written to disk in plaintext and are NEVER echoed to the
# terminal. Staging secrets are stored in a secrets manager and read at
# runtime by the deployment workflow:
#
#   SECRETS_BACKEND=github  (default) -> GitHub Actions secrets via `gh secret set`
#   SECRETS_BACKEND=aws               -> AWS Secrets Manager
#                                        (secret id: $AWS_SECRET_ID, default
#                                         "votechain/staging/deploy")
#
# Usage:
#   ./scripts/setup-deployment-env.sh                 # interactive setup
#   ./scripts/setup-deployment-env.sh rotate-secrets  # rotate staging secrets
#   ./scripts/setup-deployment-env.sh show-secret-id  # print secret location only
#
# Rotation path (scriptable, see docs/SECRETS_ROTATION.md):
#   1. Generate a new keypair (stellar keys generate ...).
#   2. Run `./scripts/setup-deployment-env.sh rotate-secrets` (or
#      `SECRETS_BACKEND=aws ./scripts/setup-deployment-env.sh rotate-secrets`).
#   3. The new secret is pushed straight into the secrets manager from memory;
#      the old key is revoked on-chain / removed from the manager afterwards.
#   4. Re-run the deploy workflow so staging picks up the rotated secret.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(dirname "$SCRIPT_DIR")"

# Secrets manager backend selection
SECRETS_BACKEND="${SECRETS_BACKEND:-github}"
AWS_SECRET_ID="${AWS_SECRET_ID:-votechain/staging/deploy}"
AWS_REGION="${AWS_REGION:-us-east-1}"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# ---------------------------------------------------------------------------
# Secrets manager helpers
# ---------------------------------------------------------------------------

# Push a secret value into the configured secrets manager. The value is passed
# via stdin/argv to the CLI and is never written to a file or printed.
put_secret() {
    local name="$1"
    local value="$2"

    case "$SECRETS_BACKEND" in
        github)
            printf '%s' "$value" | gh secret set "$name" -R "$REPO_FULL_NAME" >/dev/null
            ;;
        aws)
            # Store all staging secrets as a single JSON blob in AWS Secrets Manager.
            local payload
            payload=$(printf '{"%s":"%s"}' "$name" "$value")
            aws secretsmanager put-secret-value \
                --secret-id "$AWS_SECRET_ID" \
                --region "$AWS_REGION" \
                --secret-string "$payload" >/dev/null
            ;;
        *)
            echo -e "${RED}❌ Unknown SECRETS_BACKEND: $SECRETS_BACKEND (use 'github' or 'aws')${NC}" >&2
            exit 1
            ;;
    esac
}

# Fetch a secret value from the configured secrets manager at runtime.
get_secret() {
    local name="$1"

    case "$SECRETS_BACKEND" in
        github)
            # GitHub Actions secrets cannot be read back via the API; they are
            # injected into the workflow environment at runtime instead.
            echo -e "${RED}❌ GitHub Actions secrets are write-only; read them inside the workflow.${NC}" >&2
            exit 1
            ;;
        aws)
            aws secretsmanager get-secret-value \
                --secret-id "$AWS_SECRET_ID" \
                --region "$AWS_REGION" \
                --query SecretString --output text \
                | python3 -c "import json,sys; print(json.load(sys.stdin).get('$name',''))"
            ;;
        *)
            echo -e "${RED}❌ Unknown SECRETS_BACKEND: $SECRETS_BACKEND${NC}" >&2
            exit 1
            ;;
    esac
}

# ---------------------------------------------------------------------------
# Prerequisite checks
# ---------------------------------------------------------------------------

check_prerequisites() {
    echo "📋 Checking prerequisites..."

    if ! command -v stellar &> /dev/null; then
        echo -e "${YELLOW}ℹ️  Stellar CLI not installed. Installing...${NC}"
        cargo install --locked stellar-cli --features opt
    fi

    if [[ "$SECRETS_BACKEND" == "github" ]]; then
        if ! command -v gh &> /dev/null; then
            echo -e "${RED}❌ GitHub CLI (gh) not found. Please install it:${NC}"
            echo "   https://cli.github.com"
            exit 1
        fi
        if ! gh auth status &> /dev/null; then
            echo -e "${RED}❌ Not authenticated with GitHub. Run: gh auth login${NC}"
            exit 1
        fi
    elif [[ "$SECRETS_BACKEND" == "aws" ]]; then
        if ! command -v aws &> /dev/null; then
            echo -e "${RED}❌ AWS CLI not found. Please install it:${NC}"
            echo "   https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html"
            exit 1
        fi
        if ! aws sts get-caller-identity >/dev/null 2>&1; then
            echo -e "${RED}❌ Not authenticated with AWS. Configure credentials first.${NC}"
            exit 1
        fi
    else
        echo -e "${RED}❌ Unknown SECRETS_BACKEND: $SECRETS_BACKEND (use 'github' or 'aws')${NC}"
        exit 1
    fi

    echo -e "${GREEN}✓ Prerequisites satisfied (backend: $SECRETS_BACKEND)${NC}"
    echo ""
}

# Resolve repository full name (owner/repo)
resolve_repo() {
    REPO_FULL_NAME="${REPO_FULL_NAME:-$(cd "$REPO_DIR" && git remote get-url origin | sed 's/.*://;s/\.git$//')}"
    echo "📦 Repository: $REPO_FULL_NAME"
    echo ""
}

# ---------------------------------------------------------------------------
# Modes
# ---------------------------------------------------------------------------

mode_show_secret_id() {
    echo "Secrets backend: $SECRETS_BACKEND"
    if [[ "$SECRETS_BACKEND" == "aws" ]]; then
        echo "AWS Secrets Manager secret id: $AWS_SECRET_ID (region: $AWS_REGION)"
    else
        echo "GitHub Actions secrets in repository: $REPO_FULL_NAME"
        echo "  - SOROBAN_ACCOUNT"
        echo "  - SOROBAN_SECRET_KEY"
    fi
}

mode_rotate_secrets() {
    echo "🔄 Rotating staging secrets"
    echo "==========================="
    echo ""
    echo "This will generate a NEW keypair and push it directly into the"
    echo "secrets manager ($SECRETS_BACKEND). The secret is never written to disk."
    echo ""
    read -p "Continue? (y/n): " -n 1 -r
    echo ""
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        echo -e "${YELLOW}ℹ️  Rotation cancelled${NC}"
        exit 0
    fi

    read -p "Enter account name (e.g., 'votechain-deploy'): " account_name
    echo -e "${YELLOW}Generating new keypair...${NC}"

    # Generate keypair in memory; do not persist to disk.
    local keypair public_key secret_key
    keypair=$(stellar keys generate --network testnet "$account_name" 2>&1)
    public_key=$(echo "$keypair" | grep "Public Key:" | awk '{print $3}')
    secret_key=$(echo "$keypair" | grep "Secret Key:" | awk '{print $3}')

    if [[ -z "$public_key" || -z "$secret_key" ]]; then
        echo -e "${RED}❌ Failed to generate keypair${NC}" >&2
        exit 1
    fi

    echo -e "${GREEN}✓ New keypair generated${NC}"
    echo "   Public Key: $public_key"
    echo "   Secret Key: [redacted]"
    echo ""

    echo "Pushing new secrets to secrets manager ($SECRETS_BACKEND)..."
    put_secret "SOROBAN_ACCOUNT" "$public_key"
    put_secret "SOROBAN_SECRET_KEY" "$secret_key"
    echo -e "${GREEN}✓ Secrets rotated in secrets manager${NC}"
    echo ""
    echo "🎯 Next steps:"
    echo "1. Re-run the deploy workflow so staging picks up the rotated secret."
    echo "2. Revoke the previous key on-chain / remove it from the manager."
    echo "3. See docs/SECRETS_ROTATION.md for the full rotation runbook."
}

mode_setup() {
    echo "🚀 VoteChain Deployment Environment Setup"
    echo "=========================================="
    echo ""

    check_prerequisites
    resolve_repo

    # Determine if creating new account or using existing
    echo "🔑 Stellar Account Setup"
    echo "========================"
    echo ""
    echo "1. Create NEW testnet deployment account"
    echo "2. Use EXISTING account"
    read -p "Choose (1 or 2): " choice

    ACCOUNT_PUBLIC=""
    ACCOUNT_SECRET=""

    if [[ "$choice" == "1" ]]; then
        echo ""
        read -p "Enter account name (e.g., 'votechain-deploy'): " account_name

        echo -e "${YELLOW}Generating new keypair...${NC}"
        # Generate keypair in memory; never write to disk.
        KEYPAIR=$(stellar keys generate --network testnet "$account_name" 2>&1)

        # Extract keys from output
        ACCOUNT_PUBLIC=$(echo "$KEYPAIR" | grep "Public Key:" | awk '{print $3}')
        ACCOUNT_SECRET=$(echo "$KEYPAIR" | grep "Secret Key:" | awk '{print $3}')

        echo -e "${GREEN}✓ Keypair generated${NC}"
        echo ""
        echo "📝 New Account Details:"
        echo "   Public Key:  $ACCOUNT_PUBLIC"
        echo "   Secret Key:  [redacted — stored only in secrets manager]"
        echo ""
        echo -e "${YELLOW}⚠️  The secret key is never written to disk or printed.${NC}"
        echo ""

        # Offer to fund account via Friendbot
        echo "🪣 Funding Account via Friendbot..."
        echo "   URL: https://friendbot.stellar.org/?addr=$ACCOUNT_PUBLIC"
        echo ""

        if command -v curl &> /dev/null; then
            echo "Attempting to fund account..."
            if RESPONSE=$(curl -s "https://friendbot.stellar.org/?addr=$ACCOUNT_PUBLIC"); then
                if echo "$RESPONSE" | grep -q "successful"; then
                    echo -e "${GREEN}✓ Account funded with test XLM${NC}"
                else
                    echo -e "${YELLOW}⚠️  Could not auto-fund. Visit URL above to fund manually.${NC}"
                fi
            else
                echo -e "${YELLOW}⚠️  Network error. Visit Friendbot URL above to fund manually.${NC}"
            fi
        fi

    elif [[ "$choice" == "2" ]]; then
        echo ""
        read -p "Enter public key (starting with G): " ACCOUNT_PUBLIC
        read -sp "Enter secret key (starting with S): " ACCOUNT_SECRET
        echo ""
    else
        echo -e "${RED}Invalid choice${NC}"
        exit 1
    fi

    echo ""
    echo "✅ Account Setup Complete"
    echo ""

    # Configure secrets in the secrets manager
    echo "🔐 Configuring Secrets Manager ($SECRETS_BACKEND)"
    echo "================================================="
    echo ""

    read -p "Update secrets in secrets manager? (y/n): " -n 1 -r
    echo ""

    if [[ $REPLY =~ ^[Yy]$ ]]; then
        echo "Storing SOROBAN_ACCOUNT..."
        put_secret "SOROBAN_ACCOUNT" "$ACCOUNT_PUBLIC" && \
            echo -e "${GREEN}✓ SOROBAN_ACCOUNT stored${NC}" || \
            echo -e "${RED}✗ Failed to store SOROBAN_ACCOUNT${NC}"

        echo "Storing SOROBAN_SECRET_KEY..."
        put_secret "SOROBAN_SECRET_KEY" "$ACCOUNT_SECRET" && \
            echo -e "${GREEN}✓ SOROBAN_SECRET_KEY stored${NC}" || \
            echo -e "${RED}✗ Failed to store SOROBAN_SECRET_KEY${NC}"
    else
        echo -e "${YELLOW}ℹ️  Skipping secret configuration${NC}"
        echo "   Secrets must be added via the secrets manager, never to disk:"
        if [[ "$SECRETS_BACKEND" == "aws" ]]; then
            echo "   aws secretsmanager put-secret-value --secret-id $AWS_SECRET_ID --region $AWS_REGION"
        else
            echo "   gh secret set SOROBAN_ACCOUNT -R $REPO_FULL_NAME"
            echo "   gh secret set SOROBAN_SECRET_KEY -R $REPO_FULL_NAME"
        fi
    fi

    echo ""
    echo "✅ Secret Configuration Complete"
    echo ""
}

# ---------------------------------------------------------------------------
# Entrypoint
# ---------------------------------------------------------------------------

MODE="${1:-setup}"

case "$MODE" in
    setup)
        mode_setup
        ;;
    rotate-secrets)
        resolve_repo
        mode_rotate_secrets
        ;;
    show-secret-id)
        resolve_repo
        mode_show_secret_id
        ;;
    *)
        echo -e "${RED}❌ Unknown mode: $MODE${NC}" >&2
        echo "Usage: $0 [setup|rotate-secrets|show-secret-id]" >&2
        exit 1
        ;;
esac

# Only run the verification/summary section in setup mode.
if [[ "$MODE" != "setup" ]]; then
    exit 0
fi

# Verify deployment configuration
echo "🔍 Verifying Deployment Configuration"
echo "======================================"
echo ""

# Check config files exist
if [[ -f "$REPO_DIR/config/testnet.toml" ]]; then
    echo -e "${GREEN}✓ Testnet config found${NC}"
    # Guard against plaintext secrets accidentally committed to config files.
    if grep -Eq '(SECRET|PRIVATE|KEY)[[:space:]]*=[[:space:]]*["'"'"']?S[A-Z2-7]{55}' "$REPO_DIR/config/testnet.toml"; then
        echo -e "${RED}✗ Plaintext secret detected in config/testnet.toml — remove it and use the secrets manager${NC}"
        exit 1
    fi
    cat "$REPO_DIR/config/testnet.toml"
else
    echo -e "${YELLOW}⚠️  Testnet config not found${NC}"
fi

# Check deployment script exists
if [[ -f "$REPO_DIR/scripts/deploy.sh" ]]; then
    echo -e "${GREEN}✓ Deployment script found${NC}"
else
    echo -e "${RED}✗ Deployment script not found${NC}"
fi

# Check workflow file exists
if [[ -f "$REPO_DIR/.github/workflows/deploy-testnet.yml" ]]; then
    echo -e "${GREEN}✓ CD workflow found${NC}"
else
    echo -e "${RED}✗ CD workflow not found${NC}"
fi

echo ""
echo "📊 Summary"
echo "=========="
echo ""
echo "Account:"
echo "  Public Key: $ACCOUNT_PUBLIC"
echo "  Network: Stellar Testnet"
echo "  RPC: https://soroban-testnet.stellar.org"
echo "  Secrets backend: $SECRETS_BACKEND"
echo ""

echo "🎯 Next Steps:"
echo "1. Commit and push changes to main branch"
echo "2. Verify deployment in Actions tab"
echo "3. Check contracts on testnet explorer"
echo ""
echo "   Repository: https://github.com/$REPO_FULL_NAME"
echo "   Actions: https://github.com/$REPO_FULL_NAME/actions"
echo "   Testnet: https://testnet.stellar.expert/search?q=$ACCOUNT_PUBLIC"
echo ""

echo -e "${GREEN}✅ Setup Complete!${NC}"
echo ""
echo "For more information, see:"
echo "  - docs/CD_PIPELINE_SETUP.md"
echo "  - docs/BRANCH_PROTECTION_SETUP.md"
echo "  - docs/SECRETS_ROTATION.md"
