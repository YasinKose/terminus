/** What one of the answers does, in the question whether to stop or to close. */
export function Choice({ name, text }: { name: string; text: string }) {
  return (
    <p>
      <span className="font-medium text-foreground">{name}:</span> {text}
    </p>
  );
}

export function Warning({ children }: { children: string }) {
  return <p className="text-status-warning">{children}</p>;
}
