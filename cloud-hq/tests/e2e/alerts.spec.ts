import { ADMIN, expect, signIn, test } from './helpers';

// Messages to the owner (docs/17 §5a): an admin saves the web address on the Overview page; the page then shows only its host, never the address, and the
// saved address can be taken away again.
test('an admin saves the address for messages, sees only its host, and removes it', async ({ page }) => {
  await signIn(page, ADMIN.name, ADMIN.password);
  const card = page.getByTestId('alerts');
  await expect(card).toContainText('No messages are sent');
  await expect(card.getByRole('button', { name: 'Send a test message' })).toBeDisabled();

  const box = card.getByLabel('Web address for messages (https://…)');
  await box.fill('https://chat.example.test/hook/the-secret-key-123');
  await card.getByRole('button', { name: 'Save address' }).click();
  await expect(card.getByText('Saved. Send a test message to check it.')).toBeVisible();
  await expect(card).toContainText('Messages go to chat.example.test.');
  await expect(box).toHaveValue(''); // not shown again
  expect(await page.content()).not.toContain('the-secret-key-123');
  await expect(card.getByRole('button', { name: 'Send a test message' })).toBeEnabled();

  // a plain-http address cannot be saved (the server refuses it as well)
  await box.fill('http://chat.example.test/hook/abcdef');
  await expect(card.getByRole('button', { name: 'Save address' })).toBeDisabled();

  await card.getByRole('button', { name: 'Remove the saved address' }).click();
  await expect(card.getByText('Removed.')).toBeVisible();
  await expect(card).toContainText('No messages are sent');
});
