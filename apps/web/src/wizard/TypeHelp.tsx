/**
 * What an annotation type records and an example of when to use it (plugin API 1.4.0), for the
 * "Add task" picker and the task editor. Built-in types name the catalog messages that translate
 * their texts (`helpIds`); a catalog plugin's texts show in English; older plugins have none.
 */
import type { AnnotationTypePlugin } from "@yggdrasil/plugin-api";
import { defineMessage, useIntl } from "react-intl";

const exampleMessage = defineMessage<{ example: string }>({
  id: "wizard.tasks.typeExample",
  defaultMessage: "For example: {example}",
});

/** The type's description and example, translated when the app's catalogs hold them. */
export function useTypeHelp(type: AnnotationTypePlugin | undefined): {
  description?: string;
  example?: string;
} {
  const intl = useIntl();
  if (!type) return {};
  const text = (id: string | undefined, english: string | undefined) => {
    if (english === undefined) return undefined;
    if (id === undefined) return english;
    // A descriptor built at runtime: the catalog holds the plugin's own message under this ID.
    const descriptor = { id, defaultMessage: english };
    return intl.formatMessage(descriptor);
  };
  return {
    description: text(type.helpIds?.description, type.description),
    example: text(type.helpIds?.example, type.example),
  };
}

export function TypeHelp({
  type,
  guide,
}: {
  type: AnnotationTypePlugin | undefined;
  guide: string;
}) {
  const intl = useIntl();
  const { description, example } = useTypeHelp(type);
  if (!description && !example) return null;
  return (
    <div className="flex flex-col gap-0.5 text-sm text-fg-muted" data-guide={guide}>
      {description && <p>{description}</p>}
      {example && <p className="italic">{intl.formatMessage(exampleMessage, { example })}</p>}
    </div>
  );
}
