import OpenAI from 'openai';

let openai: OpenAI | null = null;

function getOpenAIClient(): OpenAI | null {
  if (!openai && process.env.OPENAI_API_KEY) {
    try {
      openai = new OpenAI({
        apiKey: process.env.OPENAI_API_KEY,
      });
    } catch (error) {
      console.error('Failed to initialize OpenAI client:', error);
      return null;
    }
  }
  return openai;
}

export class OpenAIService {
  static async generateParagraph(): Promise<string> {
    // Fallback paragraphs (7 words for testing) sur
    const fallbackParagraphs = [
      'Technology transforms our daily lives through innovation and connectivity.',
      'Nature adapts to survive in challenging environments with unique strategies.',
      'Storytelling connects humanity across cultures and time through shared experiences.',
      'Science drives exploration and discovery forward with each new breakthrough.',
      'The ocean holds mysteries in its depths waiting for discovery.',
      'Space exploration expands human knowledge beyond Earth into the cosmos.',
      'Artificial intelligence revolutionizes industries and changes how we work.',
      'Music brings people together across different cultures and languages worldwide.',
      'Books open doors to new worlds and endless possibilities for learning.',
      'Travel broadens perspectives and creates lasting memories of adventure.',
    ];

    const client = getOpenAIClient();
    
    // If no API key is set, use fallback paragraphs
    if (!client) {
      console.log('OpenAI API key not set, using fallback paragraph');
      return fallbackParagraphs[Math.floor(Math.random() * fallbackParagraphs.length)];
    }

    try {
      const response = await client.chat.completions.create({
        model: 'gpt-3.5-turbo',
        messages: [
          {
            role: 'system',
            content: 'You are a helpful assistant that generates very short typing practice sentences. Generate exactly 7 words about various topics like technology, nature, history, science, or daily life. Make it engaging and suitable for quick typing practice. Return only the 7 words, nothing else.',
          },
          {
            role: 'user',
            content: 'Generate a new typing practice paragraph.',
          },
        ],
        max_tokens: 20,
        temperature: 0.8,
      });

      const paragraph = response.choices[0]?.message?.content?.trim();
      
      if (!paragraph) {
        throw new Error('Failed to generate paragraph');
      }

      return paragraph;
    } catch (error) {
      console.error('OpenAI API Error:', error);
      // Return fallback paragraph if API fails
      return fallbackParagraphs[Math.floor(Math.random() * fallbackParagraphs.length)];
    }
  }
}

