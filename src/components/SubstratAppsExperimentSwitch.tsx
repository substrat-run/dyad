import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useSettings } from "@/hooks/useSettings";
import { DEFAULT_TEMPLATE_ID, getAppTypeForTemplate } from "@/shared/templates";

export function SubstratAppsExperimentSwitch() {
  const { settings, updateSettings } = useSettings();

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <Switch
          id="enable-substrat-apps"
          aria-label="Allow Substrat apps"
          checked={!!settings?.enableSubstratApps}
          // Until settings load this reads false whatever is saved, so a click
          // would save the opposite of what the user then sees.
          disabled={!settings}
          onCheckedChange={(checked) => {
            // Turning it off while Substrat is the chosen template would leave
            // new apps pointing at a template the user can no longer pick.
            const dropsSelectedTemplate =
              !checked &&
              !!settings &&
              getAppTypeForTemplate(settings.selectedTemplateId) === "substrat";
            // The mutation shows its own error toast.
            void updateSettings({
              enableSubstratApps: checked,
              ...(dropsSelectedTemplate
                ? { selectedTemplateId: DEFAULT_TEMPLATE_ID }
                : {}),
            }).catch(() => {});
          }}
        />
        <Label htmlFor="enable-substrat-apps">Allow Substrat apps</Label>
      </div>
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        Adds the Substrat App template: multi-tenant business apps with tenancy,
        permissions and audit built in, run locally through the Substrat CLI.
        Apps you already created keep working when this is off.
      </p>
    </div>
  );
}
