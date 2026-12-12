import assert from 'node:assert/strict'
import test from 'node:test'
import { createGeminiService } from '../src/services/ai/geminiService.js'
import { createGroqService } from '../src/services/ai/groqService.js'
import { createOllamaService } from '../src/services/ai/ollamaService.js'
import { createOpenAIService } from '../src/services/ai/openaiService.js'

const complaints = [
  {
    name: 'knee locking',
    complaint: 'My knee gets stuck and I cannot fully straighten it.',
    question: 'Can you fully straighten the knee?',
    answer: 'No, it gets physically stuck.',
    currentMessage: 'It also clicks sometimes.',
  },
  {
    name: 'shoulder stiffness',
    complaint: 'My shoulder has been stiff and hard to lift overhead.',
    question: 'Can you raise the arm overhead?',
    answer: 'Only partway.',
    currentMessage: 'It has been like this for two weeks.',
  },
  {
    name: 'radiating back pain',
    complaint: 'My lower back hurts and pain travels down my left leg.',
    question: 'Do you have numbness or tingling in the leg?',
    answer: 'There is tingling in my foot.',
    currentMessage: 'I can still walk.',
  },
  {
    name: 'neck movement',
    complaint: 'My neck hurts and I cannot turn it fully to the left.',
    question: 'Did this start after an injury?',
    answer: 'No, it came on gradually.',
    currentMessage: 'Turning still hurts.',
  },
  {
    name: 'wrist injury',
    complaint: 'I fell on my wrist yesterday and it is swollen.',
    question: 'Can you move your fingers and feel touch normally?',
    answer: 'Yes, I can move them.',
    currentMessage: 'I can use the hand a little.',
  },
  {
    name: 'hip mobility',
    complaint: 'My hip hurts when I walk and I have started limping.',
    question: 'Can you bear weight on that leg?',
    answer: 'Yes, but it hurts.',
    currentMessage: 'The pain is mostly in the groin.',
  },
  {
    name: 'ankle injury',
    complaint: 'I rolled my ankle and it became swollen.',
    question: 'Could you take four steps after the injury?',
    answer: 'No, I could not.',
    currentMessage: 'It is still difficult to stand on it.',
  },
  {
    name: 'elbow movement',
    complaint: 'My elbow is sore and does not straighten fully.',
    question: 'Did it happen after a fall or impact?',
    answer: 'After I bumped it yesterday.',
    currentMessage: 'It is tender when I move it.',
  },
  {
    name: 'forearm tingling',
    complaint: 'I have forearm pain with tingling in my fingers.',
    question: 'Which fingers feel tingly?',
    answer: 'Mostly the thumb and index finger.',
    currentMessage: 'It gets worse when I grip things.',
  },
]

function createProviderHarness(providerName) {
  let request
  let service

  if (providerName === 'gemini') {
    service = createGeminiService({
      getApiKey: () => 'test-key',
      getModelName: () => 'test-model',
      getThinkingLevel: () => undefined,
      createClient: () => ({
        models: {
          async generateContent(input) {
            request = input
            return { text: 'A cautious preliminary response.' }
          },
        },
      }),
    })
  } else if (providerName === 'ollama') {
    service = createOllamaService({
      getBaseUrl: () => 'http://localhost:11434',
      getModelName: () => 'test-model',
      timeoutMs: 1000,
      async fetchImpl(_url, options) {
        request = JSON.parse(options.body)
        return {
          ok: true,
          status: 200,
          async json() {
            return { message: { content: 'A cautious preliminary response.' } }
          },
        }
      },
    })
  } else {
    const createClient = () => ({
      chat: {
        completions: {
          async create(input) {
            request = input
            return {
              choices: [
                { message: { content: 'A cautious preliminary response.' } },
              ],
            }
          },
        },
      },
    })
    const options = {
      getApiKey: () => 'test-key',
      getModelName: () => 'test-model',
      createClient,
    }
    service =
      providerName === 'groq'
        ? createGroqService(options)
        : createOpenAIService(options)
  }

  return {
    async send(message, history) {
      return service(message, history)
    },
    getRequest() {
      return request
    },
  }
}

function getSystemInstruction(providerName, request) {
  if (providerName === 'gemini') {
    return request.config.systemInstruction
  }
  return request.messages[0].content
}

function getConversationText(providerName, request) {
  if (providerName === 'gemini') {
    return request.contents
      .flatMap((entry) => entry.parts.map((part) => part.text ?? ''))
      .join('\n')
  }

  return request.messages
    .slice(1)
    .map((entry) => entry.content)
    .join('\n')
}

test('all supported providers receive adaptive instructions and current orthopedic context', async (t) => {
  for (const providerName of ['gemini', 'openai', 'groq', 'ollama']) {
    await t.test(providerName, async (providerTest) => {
      for (const complaint of complaints) {
        await providerTest.test(complaint.name, async () => {
          const harness = createProviderHarness(providerName)
          const history = [
            { role: 'user', message_content: complaint.complaint },
            { role: 'assistant', message_content: complaint.question },
            { role: 'user', message_content: complaint.answer },
          ]

          assert.equal(
            await harness.send(complaint.currentMessage, history),
            'A cautious preliminary response.',
          )

          const request = harness.getRequest()
          const instructions = getSystemInstruction(providerName, request)
          const conversation = getConversationText(providerName, request)

          const adaptiveInstructionRequirements =
            providerName === 'ollama'
              ? [
                  /No fixed question count/i,
                  /Ask only for missing facts that could change assessment/i,
                  /Stop when sufficient; don't ask irrelevant questions/i,
                  /Omission is unknown, not negative/i,
                ]
              : [
                  /There is no fixed number of questions/i,
                  /Ask only for missing details/i,
                  /stop interviewing/i,
                  /Treat every unstated detail as unknown/i,
                ]
          for (const requirement of adaptiveInstructionRequirements) {
            assert.match(instructions, requirement)
          }
          assert.match(conversation, new RegExp(complaint.complaint, 'i'))
          assert.match(conversation, new RegExp(complaint.question, 'i'))
          assert.match(conversation, new RegExp(complaint.answer, 'i'))
          assert.match(conversation, new RegExp(complaint.currentMessage, 'i'))
        })
      }
    })
  }
})
