import * as assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

import { baseOf, findSkillFile, splitSkill, type SkillIo } from '../skillfile'

const io: SkillIo = {
  exists: p => fs.promises.access(p).then(() => true, () => false),
  list: d => fs.promises.readdir(d).catch(() => []),
}
const put = (file: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '# skill')
  return file
}

test('a skill is found in the project, above it, in the home folder, or in an installed plugin', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acs-skill-'))
  const home = path.join(root, 'home')
  const proj = path.join(root, 'proj')
  const inProject = put(path.join(proj, '.claude/skills/mine/SKILL.md'))
  const above = put(path.join(proj, '.github/skills/shared/SKILL.md'))
  const own = put(path.join(home, '.claude/skills/personal/SKILL.md'))
  const legacy = put(path.join(proj, '.claude/commands/deploy/staging.md'))
  put(path.join(home, '.claude/plugins/cache/mkt/other/1.0.0/skills/docs/SKILL.md'))
  put(path.join(home, '.claude/plugins/cache/mkt/tools/1.0.0/skills/docs/SKILL.md'))
  const newest = put(path.join(home, '.claude/plugins/cache/mkt/tools/1.2.0/skills/docs/SKILL.md'))
  const where = { io, cwd: path.join(proj, 'src/deep'), home }
  assert.equal(await findSkillFile('mine', where), inProject)
  assert.equal(await findSkillFile('shared', where), above)
  assert.equal(await findSkillFile('personal', where), own)
  assert.equal(await findSkillFile('deploy:staging', where), legacy)
  assert.equal(await findSkillFile('tools:docs', where), newest)
  assert.equal(await findSkillFile('nothing', where), undefined)
  assert.equal(await findSkillFile('../escape', where), undefined)
  // The folder the agent said it loaded the skill from wins.
  assert.equal(await findSkillFile('mine', { ...where, base: path.dirname(own) }), own)
  fs.rmSync(root, { recursive: true, force: true })
})

test('a plugin skill name and the folder a result names', () => {
  assert.deepEqual(splitSkill('tools:docs'), { plugin: 'tools', skill: 'docs' })
  assert.deepEqual(splitSkill('docs'), { plugin: '', skill: 'docs' })
  assert.equal(baseOf('Launching skill\nBase directory for this skill: /a/b\n\nbody'), '/a/b')
  assert.equal(baseOf('nothing'), undefined)
})
