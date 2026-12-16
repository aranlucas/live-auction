import { LogIn, LogOut, Plus, UserRound } from "lucide-react";
import { toast } from "sonner";
import type { Account } from "#/hooks/use-account";
import { errorMessage } from "#/lib/auction-api";

interface AccountControlsProps {
  account: Account;
  onHostLot: () => void;
}

export function AccountControls({ account, onHostLot }: AccountControlsProps) {
  if (account.pending) {
    return null;
  }

  if (!account.user) {
    return (
      <button
        className="header-button"
        type="button"
        onClick={() => {
          account.signIn().catch((error: Error) => toast.error(errorMessage(error)));
        }}
      >
        <LogIn size={14} />
        Sign in
      </button>
    );
  }

  const accountId = account.token?.accountId;

  return (
    <>
      <button
        className="account-chip"
        type="button"
        disabled={!accountId}
        title={
          accountId ? `Account ID ${accountId}. Select to copy it for the operator.` : undefined
        }
        onClick={() => {
          if (accountId) {
            navigator.clipboard
              .writeText(accountId)
              .then(() => toast.success("Account ID copied"))
              .catch(() => toast.message(`Account ID ${accountId}`));
          }
        }}
      >
        <UserRound size={14} />
        <span>{account.user.name || account.user.email}</span>
      </button>
      <button className="header-button" type="button" disabled={!accountId} onClick={onHostLot}>
        <Plus size={14} />
        Host a lot
      </button>
      <button
        className="header-button"
        type="button"
        onClick={() => {
          account.signOut().catch((error: Error) => toast.error(errorMessage(error)));
        }}
      >
        <LogOut size={14} />
        Sign out
      </button>
    </>
  );
}
