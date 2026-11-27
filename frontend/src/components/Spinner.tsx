/** A dot-sized loading indicator; surrounding text supplies the status. */
export function Spinner() {
  return <span aria-hidden="true" className="inline-block size-[0.7em] align-baseline rounded-full border-[1.5px] border-current border-r-transparent text-accent motion-safe:animate-spin" />;
}
