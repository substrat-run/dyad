import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useSettings } from "@/hooks/useSettings";

export function SubstratAutoApproveDesignSwitch() {
  const { settings, updateSettings } = useSettings();
  // Unset means on.
  const isEnabled = settings?.substratAutoApproveDesign !== false;

  return (
    <div className="space-y-1">
      <div className="flex items-center space-x-2">
        <Switch
          id="enable-substrat-auto-approve-design"
          aria-label="Approve Substrat designs automatically"
          checked={isEnabled}
          onCheckedChange={(checked) => {
            updateSettings({ substratAutoApproveDesign: checked });
          }}
        />
        <Label htmlFor="enable-substrat-auto-approve-design">
          Approve Substrat designs automatically
        </Label>
      </div>
      <div className="text-sm text-gray-500 dark:text-gray-400">
        In Substrat apps started from Dyad's starter, approve the design as soon
        as it checks out, then generate the app. Turn this off to read and
        approve each design yourself in the Spec tab. Publishing still asks you
        to acknowledge permission and migration changes.
      </div>
    </div>
  );
}
