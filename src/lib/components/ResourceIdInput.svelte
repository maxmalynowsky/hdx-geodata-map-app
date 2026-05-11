<script lang="ts">
  let {
    onSubmit,
  }: {
    onSubmit: (id: string) => void;
  } = $props();

  let value = $state("");

  // CKAN resource IDs are UUIDs but accept any non-empty string and let the
  // CKAN call surface a helpful error.
  function submit(e: SubmitEvent) {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) return;
    onSubmit(extractId(trimmed));
  }

  // Permit pasting the full /resource/<id> URL, the bare UUID, or even a
  // /dataset/.../resource/<id> path.
  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  function extractId(s: string): string {
    const m = s.match(UUID_RE);
    return m ? m[0] : s;
  }
</script>

<form class="rid-input" onsubmit={submit}>
  <input
    type="text"
    placeholder="Paste a resource ID or HDX URL"
    bind:value
    aria-label="HDX resource ID"
  />
  <button type="submit" disabled={!value.trim()}>Load</button>
</form>

<style>
  .rid-input {
    display: flex;
    gap: 0.4rem;
  }
  input {
    flex: 1;
    padding: 0.5rem 0.6rem;
    border: 1px solid #d1d5db;
    border-radius: 6px;
    font-size: 0.875rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    min-width: 0;
  }
  input:focus {
    outline: 2px solid #1d4ed8;
    outline-offset: -1px;
  }
  button {
    padding: 0.5rem 0.9rem;
    background: #1d4ed8;
    color: #fff;
    border: none;
    border-radius: 6px;
    font-size: 0.875rem;
    font-weight: 500;
    cursor: pointer;
  }
  button:hover:not(:disabled) {
    background: #1e40af;
  }
  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
