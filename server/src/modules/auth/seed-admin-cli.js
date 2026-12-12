// The interactive part of `npm run seed:admin` (docs/api/auth.md section 6): prompts, password
// confirmation and messages. Kept apart from scripts/seed-admin.js so it can be tested with fake
// terminal streams; the script only adds configuration and the database connection.
//
// The password is read hidden, twice, and is never printed, logged or put in an error message.
import { createTerminalReader, PromptCancelledError } from '../../lib/terminal.js';
import { AdminBootstrapError, validateAdminInput } from './admin-bootstrap.js';

export const EXIT = Object.freeze({ OK: 0, REFUSED: 1, CANCELLED: 130 });

/**
 * @param {object} deps
 * @param {NodeJS.ReadStream} deps.input an interactive terminal
 * @param {NodeJS.WritableStream} deps.output
 * @param {string} deps.databaseName shown to the operator before anything is written
 * @param {() => Promise<boolean>} deps.isBootstrapped
 * @param {(details: { email: string, fullName: string, password: string }) =>
 *   Promise<{ userId: unknown }>} deps.bootstrap
 * @returns {Promise<number>} process exit code
 */
export async function runSeedAdmin({ input, output, databaseName, isBootstrapped, bootstrap }) {
  const print = (line = '') => output.write(`${line}\n`);

  print('NEXORA: create the first administrator');
  print(`Database: ${databaseName}`);
  print('');

  // Refuse before asking for any secret.
  if (await isBootstrapped()) {
    print('An administrator has already been bootstrapped. Nothing was changed.');
    return EXIT.REFUSED;
  }

  const reader = createTerminalReader({ input, output });
  try {
    const email = await reader.readLine('Email: ');
    const fullName = await reader.readLine('Full name: ');
    print('Password: 15 to 128 characters; spaces allowed. It is not shown as you type.');
    const password = await reader.readLine('Password: ', { hidden: true });

    // Report a policy problem now, before the operator types the password a second time.
    const problem = validateAdminInput({ email, fullName, password });
    if (problem) {
      print(`Not created: ${problem.message}. Nothing was changed.`);
      return EXIT.REFUSED;
    }

    const confirmation = await reader.readLine('Repeat password: ', { hidden: true });
    if (confirmation !== password) {
      print('Not created: the two passwords do not match. Nothing was changed.');
      return EXIT.REFUSED;
    }

    const answer = await reader.readLine(
      `Create administrator ${email.trim()} in database "${databaseName}"? Type yes to continue: `,
    );
    if (answer.trim() !== 'yes') {
      print('Cancelled. Nothing was changed.');
      return EXIT.REFUSED;
    }

    const { userId } = await bootstrap({ email, fullName, password });
    print(`Administrator created (user id ${userId}).`);
    print('This command will refuse to run again for this database.');
    return EXIT.OK;
  } catch (err) {
    if (err instanceof PromptCancelledError) {
      print('Cancelled. Nothing was changed.');
      return EXIT.CANCELLED;
    }
    if (err instanceof AdminBootstrapError) {
      print(`Not created: ${err.message}`);
      return EXIT.REFUSED;
    }
    throw err;
  } finally {
    reader.close();
  }
}
