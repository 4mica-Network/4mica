import { Button, Modal, Segmented } from "@4mica/ui";
import { useAppDispatch, useAppSelector } from "@stores/hooks";
import type { Permission } from "@stores/organization/type";
import { PROJECT_ROLES, type ProjectRole } from "@stores/project/type";
import {
  clearSecurityFailure,
  runSecurityOp,
  securityPendingKeys,
  selectIsSecurityPending,
  selectSecurityFailure,
} from "@stores/security";
import type { CustomRole } from "@stores/security/type";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ComboBox,
  FieldRow,
  InlineFieldRow,
  TextArea,
  TextInput,
} from "@/components/form";
import { useOnSuccess } from "@/hooks/useOnSuccess";
import { onlyAssignable } from "./permissions";

export function PermissionPicker({
  assignable,
  selected,
  onChange,
}: {
  assignable: Permission[];
  selected: Permission[];
  onChange: (next: Permission[]) => void;
}) {
  const { t } = useTranslation();
  const label = (permission: Permission) =>
    t(`security.permission.${permission}`, { defaultValue: permission });
  const chosen = onlyAssignable(selected, assignable);

  return (
    <ComboBox
      id="role-permissions"
      options={assignable.map((permission) => ({
        value: permission,
        title: label(permission),
      }))}
      selectedValues={chosen}
      selectedText={(count) =>
        count <= 2
          ? chosen.map(label).join(", ")
          : t("security.roles.permissionCount", { count })
      }
      onChange={(values) =>
        onChange(assignable.filter((item) => values.includes(item)))
      }
      data-testid="role-permissions"
    />
  );
}

export function RoleFormModal({
  isOpen,
  role,
  assignable,
  onClose,
}: {
  isOpen: boolean;
  role: CustomRole | null;
  assignable: Permission[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dispatch = useAppDispatch();
  const key = securityPendingKeys.op("saveRole", role?.id);
  const isSaving = useAppSelector(selectIsSecurityPending(key));
  const failure = useAppSelector(selectSecurityFailure(key));
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [permissions, setPermissions] = useState<Permission[]>([]);
  const [projectRole, setProjectRole] = useState<ProjectRole>("VIEWER");

  useEffect(() => {
    if (isOpen) {
      setName(role?.name ?? "");
      setDescription(role?.description ?? "");
      setPermissions(onlyAssignable(role?.permissions ?? [], assignable));
      setProjectRole(role?.projectRole ?? "VIEWER");
      dispatch(clearSecurityFailure());
    }
  }, [isOpen, role, assignable, dispatch]);

  useOnSuccess(isSaving, failure !== null, onClose);

  const submit = () => {
    if (!name.trim()) {
      return;
    }
    dispatch(
      runSecurityOp({
        op: "saveRole",
        ...(role ? { id: role.id } : {}),
        data: {
          name: name.trim(),
          description: description.trim() || null,
          permissions: onlyAssignable(permissions, assignable),
          projectRole,
        },
      }),
    );
  };

  return (
    <Modal
      closeLabel={t("modal.close")}
      isOpen={isOpen}
      onClose={onClose}
      title={
        role ? t("security.roles.editTitle") : t("security.roles.createTitle")
      }
      description={t("security.roles.formDescription")}
      size="lg"
      data-testid="role-modal"
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button intent="ghost" size="sm" onClick={onClose}>
            {t("confirm.cancel")}
          </Button>
          <Button
            intent="invert"
            size="sm"
            className="btn-no-lift min-w-24 text-sm"
            loading={isSaving}
            disabled={!name.trim()}
            onClick={submit}
            data-testid="role-modal-submit"
          >
            {t("security.save")}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col">
        <FieldRow title={t("security.roles.fields.name")} htmlFor="role-name">
          <TextInput
            id="role-name"
            value={name}
            maxLength={80}
            error={failure?.issues.name}
            onChange={setName}
          />
        </FieldRow>
        <FieldRow
          title={t("security.roles.fields.description")}
          htmlFor="role-description"
        >
          <TextArea
            id="role-description"
            value={description}
            rows={2}
            maxLength={500}
            onChange={setDescription}
          />
        </FieldRow>
        <FieldRow
          title={t("security.roles.fields.permissions")}
          htmlFor="role-permissions"
        >
          <PermissionPicker
            assignable={assignable}
            selected={permissions}
            onChange={setPermissions}
          />
        </FieldRow>
        <InlineFieldRow
          title={t("security.roles.fields.projectRole")}
          description={t("security.roles.fields.projectRoleHint")}
        >
          <Segmented
            label={t("security.roles.fields.projectRole")}
            value={projectRole}
            options={PROJECT_ROLES.map((value) => ({
              value,
              label: t(`security.projectRole.${value}`),
            }))}
            onChange={setProjectRole}
          />
        </InlineFieldRow>
      </div>
    </Modal>
  );
}
