import { useEffect } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useForm } from "@tanstack/react-form";
import { ChevronDown, KeyRound, LoaderCircle, Settings2, Sparkles, X } from "lucide-react";
import { testRoomConfigSchema, type TestRoomConfig } from "#/lib/room-config";

interface SetupDialogProps {
  config: TestRoomConfig;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (config: TestRoomConfig) => void;
  onLaunchDemo: () => Promise<boolean>;
  launchingDemo: boolean;
}

export function SetupDialog({
  config,
  open,
  onOpenChange,
  onSave,
  onLaunchDemo,
  launchingDemo,
}: SetupDialogProps) {
  const form = useForm({
    defaultValues: config,
    validators: { onSubmit: testRoomConfigSchema },
    onSubmit: ({ value }) => {
      onSave(
        testRoomConfigSchema.parse(
          import.meta.env.DEV
            ? value
            : { ...value, sellerToken: "", bidderToken: "", viewerToken: "" },
        ),
      );
      onOpenChange(false);
    },
  });

  useEffect(() => {
    if (open) {
      form.reset(config);
    }
  }, [config, form, open]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="dialog-content" aria-describedby="setup-description">
          <div className="dialog-heading">
            <div>
              <Dialog.Title>Room setup</Dialog.Title>
              <Dialog.Description id="setup-description">
                Start instantly with a temporary room, or select a room for your signed-in account.
              </Dialog.Description>
            </div>
            <Dialog.Close className="icon-button" aria-label="Close setup">
              <X size={18} />
            </Dialog.Close>
          </div>

          <div className="instant-demo-card">
            <div className="instant-demo-copy">
              <span className="instant-demo-icon">
                <Sparkles size={19} />
              </span>
              <div>
                <strong>Instant demo room</strong>
                <p>Creates and starts a private auction with 15-minute credentials.</p>
              </div>
            </div>
            <button
              className="primary-button"
              type="button"
              disabled={launchingDemo}
              onClick={() => {
                (async () => {
                  if (await onLaunchDemo()) {
                    onOpenChange(false);
                  }
                })().catch(globalThis.reportError);
              }}
            >
              {launchingDemo ? <LoaderCircle className="spin" size={18} /> : <Sparkles size={18} />}
              {launchingDemo ? "Starting…" : "Launch instant demo"}
            </button>
          </div>

          <details className="advanced-setup">
            <summary>
              <span>Advanced setup</span>
              <ChevronDown size={16} />
            </summary>
            <form
              className="setup-form"
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                form.handleSubmit().catch(globalThis.reportError);
              }}
            >
              <div className="form-section">
                <div className="form-section-title">
                  <Settings2 size={17} />
                  Room
                </div>
                <form.Field name="apiBaseUrl">
                  {(field) => (
                    <label className="field-label">
                      API base URL
                      <input
                        type="url"
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(event) => field.handleChange(event.target.value)}
                        spellCheck={false}
                      />
                    </label>
                  )}
                </form.Field>
                <form.Field name="auctionId">
                  {(field) => (
                    <label className="field-label">
                      Auction ID
                      <input
                        value={field.state.value}
                        onBlur={field.handleBlur}
                        onChange={(event) => field.handleChange(event.target.value)}
                        pattern={String.raw`[A-Za-z0-9_\-]{1,100}`}
                        spellCheck={false}
                      />
                    </label>
                  )}
                </form.Field>
              </div>
              {import.meta.env.DEV &&
                typeof location !== "undefined" &&
                location.hostname === "127.0.0.1" && (
                  <div className="form-section">
                    <div className="form-section-title">
                      <KeyRound size={17} />
                      Short-lived JWTs
                    </div>
                    {(
                      [
                        ["sellerToken", "Seller token"],
                        ["bidderToken", "Bidder token"],
                        ["viewerToken", "Viewer token"],
                      ] as const
                    ).map(([name, label]) => (
                      <form.Field key={name} name={name}>
                        {(field) => (
                          <label className="field-label">
                            {label}
                            <textarea
                              rows={2}
                              value={field.state.value}
                              onBlur={field.handleBlur}
                              onChange={(event) => field.handleChange(event.target.value.trim())}
                              placeholder="eyJhbGciOiJFUzI1NiIs…"
                              spellCheck={false}
                            />
                          </label>
                        )}
                      </form.Field>
                    ))}
                  </div>
                )}{" "}
              <form.Subscribe selector={(state) => [state.canSubmit, state.isSubmitting]}>
                {([canSubmit, isSubmitting]) => (
                  <button
                    type="submit"
                    className="primary-button dialog-submit"
                    disabled={!canSubmit}
                  >
                    {isSubmitting ? "Saving…" : "Connect room"}
                  </button>
                )}
              </form.Subscribe>
            </form>
          </details>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
